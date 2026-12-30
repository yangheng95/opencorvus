import { mediaTypeOf, extensionFor, displayFilename as attachmentDisplayFilename } from "./attachment-names"
import crypto from "node:crypto"
import fs from "node:fs/promises"
import { setImmediate } from "node:timers/promises"
import path from "node:path"
import { createPreparedImageCache } from "@/util/prepared-image-cache"
import {
  ATTACHMENT_IMAGE_DISPLAY_VARIANT,
  ATTACHMENT_IMAGE_PREVIEW_VARIANT as SHARED_ATTACHMENT_IMAGE_PREVIEW_VARIANT,
  SCREENSHOT_BROWSER_THUMBNAIL_VARIANT as SHARED_SCREENSHOT_BROWSER_THUMBNAIL_VARIANT
} from "@opencorvus-ai/transport-protocol"
import { requireRuntimePackage } from "@/runtime/package-require"
import { ATTACHMENT_ROUTE_PREFIX, attachmentNameFromUrl } from "@opencorvus-ai/transport-protocol"
import { NamedError } from "@opencorvus-ai/util/error"
import z from "zod"

const sharp = requireRuntimePackage<typeof import("sharp", { with: { "resolution-mode": "require" } })>("sharp")

function verifyContent(reference: Reference, size: number, sha: string) {
  if (size !== reference.size) throw new Error(`attachment blob does not match canonical metadata: ${reference.url}`)
  if (sha !== reference.sha) throw new Error(`attachment blob digest does not match canonical metadata: ${reference.url}`)
}

const CONTENT_CHUNK_BYTES = 256 * 1024

export class PreparedContent {
  readonly #sha: string
  constructor(readonly bytes: Buffer, hash = crypto.createHash("sha256").update(bytes)) {
    this.#sha = hash.digest("hex")
    Object.freeze(this)
  }
  get sha() {
    return this.#sha
  }
}

/** The caller transfers a freshly read buffer for read-only use through
 * publication. Project, media and occurrence names remain caller-specific. */
export async function prepareContent(bytes: Buffer, original?: Reference, signal?: AbortSignal) {
  signal?.throwIfAborted()
  const hash = crypto.createHash("sha256")
  // Keep one ordered digest. Yield between slices so other projects can
  // process input and cancellation before another large decode starts.
  for (let start = 0; start < bytes.length; start += CONTENT_CHUNK_BYTES) {
    if (start) {
      await setImmediate()
      signal?.throwIfAborted()
    }
    hash.update(bytes.subarray(start, start + CONTENT_CHUNK_BYTES))
  }
  const content = new PreparedContent(bytes, hash)
  if (original) verifyContent(original, bytes.byteLength, content.sha)
  return content
}

/** Calculate the canonical identity without publishing any bytes. */
export function describe(projectID: string, data: Buffer | PreparedContent, mime: string, displayName?: string | { generatedStem: string }) {
  const { sha, bytes } = data instanceof PreparedContent ? data : new PreparedContent(data)
  const ext = extensionFor(mime, typeof displayName === "string" ? displayName : undefined)
  const filename = typeof displayName === "object"
    ? contentAddressedDisplayFilename(`${displayName.generatedStem}.${ext}`, sha)
    : displayName
  const name = `${sha}.${ext}`
  return { name, reference: { sha, url: `${ROUTE_PREFIX}/${projectID}/${name}`, mime, size: bytes.byteLength, filename } }
}

export const ROUTE_PREFIX = ATTACHMENT_ROUTE_PREFIX
export const MAX_LOCAL_FILE_ATTACHMENT_BYTES = 50 * 1024 * 1024
export const SCREENSHOT_BROWSER_THUMBNAIL_VARIANT = SHARED_SCREENSHOT_BROWSER_THUMBNAIL_VARIANT
export const IMAGE_PREVIEW_VARIANT = SHARED_ATTACHMENT_IMAGE_PREVIEW_VARIANT
const IMAGE_RENDITION_MIME = "image/webp"
const IMAGE_RENDITION_PROFILES = {
  [SCREENSHOT_BROWSER_THUMBNAIL_VARIANT]: { width: 360, height: 240, webp: { quality: 78, effort: 4 } },
  [IMAGE_PREVIEW_VARIANT]: { width: 4096, height: 4096, webp: { lossless: true, effort: 4 } },
} as const
export type ImageRenditionVariant = keyof typeof IMAGE_RENDITION_PROFILES
export const ImageRenditionError = NamedError.create(
  "AttachmentImageRenditionError",
  z.object({
    url: z.string(),
    variant: z.enum(Object.keys(IMAGE_RENDITION_PROFILES) as ImageRenditionVariant[]),
    message: z.string(),
  }),
)

export const MediaTypeConflictError = NamedError.create(
  "AttachmentMediaTypeConflictError",
  z.object({
    url: z.string(),
    publishedMime: z.string(),
    requestedMime: z.string(),
    message: z.string(),
  }),
)

export const ProjectBoundaryError = NamedError.create(
  "AttachmentProjectBoundaryError",
  z.object({
    url: z.string(),
    actualProjectID: z.string(),
    expectedProjectID: z.string(),
    message: z.string(),
  }),
)

export const InvalidImageError = NamedError.create(
  "AttachmentInvalidImageError",
  z.object({
    mime: z.string(),
    size: z.number().int().nonnegative(),
    reason: z.enum(["empty", "format_mismatch", "unreadable"]).optional(),
    message: z.string(),
  }),
)

const VALIDATED_RASTER_IMAGE_MIMES = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
  "image/bmp",
  "image/avif",
])

const RASTER_MIME_BY_SHARP_FORMAT: Record<string, string> = {
  png: "image/png",
  jpeg: "image/jpeg",
  jpg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
  bmp: "image/bmp",
  avif: "image/avif",
  heif: "image/avif",
}

function validateWindowsBmpBytes(bytes: Buffer, mime: string): void {
  const invalid = (detail?: string) =>
    new InvalidImageError({
      mime,
      size: bytes.byteLength,
      reason: "unreadable",
      message: detail ?? `Uploaded image/bmp attachment is not a valid readable image.`,
    })
  if (bytes.byteLength < 54 || bytes[0] !== 0x42 || bytes[1] !== 0x4d) throw invalid()
  const pixelOffset = bytes.readUInt32LE(10)
  const dibSize = bytes.readUInt32LE(14)
  if (dibSize < 40 || pixelOffset < 14 + dibSize || pixelOffset >= bytes.byteLength) throw invalid()
  const width = bytes.readInt32LE(18)
  const rawHeight = bytes.readInt32LE(22)
  const height = Math.abs(rawHeight)
  const planes = bytes.readUInt16LE(26)
  const bpp = bytes.readUInt16LE(28)
  const compression = bytes.readUInt32LE(30)
  if (
    width <= 0 ||
    width > 65536 ||
    height <= 0 ||
    height > 65536 ||
    planes !== 1 ||
    ![1, 4, 8, 16, 24, 32].includes(bpp)
  ) {
    throw invalid()
  }
  if (compression === 0 || compression === 3) {
    const rowStride = Math.floor((bpp * width + 31) / 32) * 4
    if (pixelOffset + rowStride * height > bytes.byteLength) throw invalid()
  }
}

export async function validateUploadImageBytes(bytes: Buffer, mime: string): Promise<void> {
  const mediaType = mediaTypeOf(mime)
  if (!VALIDATED_RASTER_IMAGE_MIMES.has(mediaType)) return
  if (bytes.byteLength === 0) {
    throw new InvalidImageError({
      mime,
      size: 0,
      reason: "empty",
      message: `Uploaded ${mediaType} attachment is empty (0 bytes).`,
    })
  }
  if (mediaType === "image/bmp") {
    validateWindowsBmpBytes(bytes, mime)
    return
  }
  try {
    const metadata = await sharp(bytes, { failOn: "error" }).metadata()
    if (!metadata.width || !metadata.height) {
      throw new Error("Decoded image has no dimensions")
    }
    const detectedMime = metadata.format ? RASTER_MIME_BY_SHARP_FORMAT[metadata.format.toLowerCase()] : undefined
    if (detectedMime !== mediaType) {
      throw new InvalidImageError({
        mime,
        size: bytes.byteLength,
        reason: "format_mismatch",
        message: `Uploaded attachment declared as ${mediaType} does not match detected image format (${detectedMime ?? metadata.format ?? "unknown"}).`,
      })
    }
    await sharp(bytes, { failOn: "error" }).stats()
  } catch (cause) {
    if (InvalidImageError.isInstance(cause)) throw cause
    throw new InvalidImageError(
      {
        mime,
        size: bytes.byteLength,
        reason: "unreadable",
        message: `Uploaded ${mediaType} attachment is not a valid readable image.`,
      },
      { cause },
    )
  }
}

export const TestHooks: {
  afterVerifiedBlobStat?: (input: { projectID: string; name: string; abs: string }) => void | Promise<void>
} = {}

export type Reference = {
  sha: string
  url: string
  mime: string
  size: number
  filename?: string
  /** Optional caller-owned annotation; the byte store never derives domain semantics. */
  intent?: string
  /** Optional caller-owned provenance annotation. */
  source?: string
}

export type PublicationResidue = {
  path: string
  exists: boolean | null
}

export class PublicationError extends AggregateError {
  override readonly name = "AttachmentStorePublicationError"

  constructor(
    cause: unknown,
    cleanupFailures: unknown[],
    public readonly residue: PublicationResidue[],
  ) {
    super([cause, ...cleanupFailures], "Attachment publication failed and cleanup left observable residue", {
      cause,
    })
  }
}

async function inspectResidue(targets: string[]): Promise<PublicationResidue[]> {
  return await Promise.all(
    targets.map(async (target) => {
      try {
        await fs.lstat(target)
        return { path: target, exists: true }
      } catch (error) {
        if (hasNodeErrorCode(error, "ENOENT")) return { path: target, exists: false }
        return { path: target, exists: null }
      }
    }),
  )
}

export async function cleanupPublication(targets: string[], cause: unknown): Promise<never> {
  const failures: unknown[] = []
  for (const target of targets) {
    try {
      await fs.rm(target, { force: true })
    } catch (error) {
      failures.push(error)
    }
  }
  if (failures.length > 0) {
    throw new PublicationError(cause, failures, await inspectResidue(targets))
  }
  throw cause
}

export async function readAttachmentBytes(source: string | fs.FileHandle, signal?: AbortSignal): Promise<Buffer> {
  signal?.throwIfAborted()
  try {
    return await fs.readFile(source, { signal })
  } catch (error) {
    // Both path and handle reads can wrap the original cancellation. Keep
    // independent filesystem errors even if cancellation arrived concurrently.
    if (signal?.aborted && error instanceof Error && error.name === "AbortError" &&
      Object.is(error.cause, signal.reason)) throw signal.reason
    throw error
  }
}

/**
 * Read a local file into memory with an upfront size guard so oversized
 * binary attachments cannot OOM the host process before persistence.
 */
export async function readBoundedLocalFile(
  absPath: string,
  maxBytes = MAX_LOCAL_FILE_ATTACHMENT_BYTES,
  signal?: AbortSignal,
): Promise<Buffer> {
  signal?.throwIfAborted()
  const stat = await fs.stat(absPath)
  if (stat.size > maxBytes) {
    throw new Error(`Local attachment file exceeds ${maxBytes} byte limit (${stat.size} bytes): ${absPath}`)
  }
  const bytes = await readAttachmentBytes(absPath, signal)
  if (bytes.byteLength > maxBytes) {
    throw new Error(`Local attachment file exceeds ${maxBytes} byte limit (${bytes.byteLength} bytes): ${absPath}`)
  }
  return bytes
}

export function createContentVerifier(reference: Reference) {
  const hash = crypto.createHash("sha256")
  let size = 0
  function update(chunk: Uint8Array) {
    hash.update(chunk)
    size += chunk.byteLength
  }
  return {
    update,
    finish() {
      verifyContent(reference, size, hash.digest("hex"))
    },
  }
}

const preparedRendition = createPreparedImageCache<Blob>("preview", (image) => image.size)

/** All representations start with a fresh verified original, including cache hits. */
export async function readRepresentation(
  readVerifiedFile: (projectID: string, name: string, options: { signal?: AbortSignal }) => Promise<{ reference: Reference; bytes: Buffer }>,
  namespace: () => string,
  projectID: string,
  name: string,
  variant: ImageRenditionVariant | typeof ATTACHMENT_IMAGE_DISPLAY_VARIANT | "",
  signal?: AbortSignal,
) {
  const original = await readVerifiedFile(projectID, name, { signal })
  if (!variant) return original
  if (variant === ATTACHMENT_IMAGE_DISPLAY_VARIANT) {
    if (mediaTypeOf(original.reference.mime) !== "image/svg+xml") return original
    variant = IMAGE_PREVIEW_VARIANT
  }

  const key = JSON.stringify([namespace(), original.reference.url, variant])
  const profile = IMAGE_RENDITION_PROFILES[variant]
  return preparedRendition(key, async () => {
    try {
      const image = await sharp(original.bytes, { failOn: "error" })
        .rotate()
        .resize({
          width: profile.width,
          height: profile.height,
          fit: "inside",
          withoutEnlargement: true,
        })
        .webp(profile.webp)
        .toBuffer()
      return new Blob([image], { type: IMAGE_RENDITION_MIME })
    } catch (cause) {
      throw new ImageRenditionError({
        url: original.reference.url,
        variant,
        message: "Unable to generate an image rendition from this attachment.",
      }, { cause })
    }
  })
}

/** A staged attachment — the result of copying a content-addressed task
 *  attachment into a build worktree's `references/` subdirectory so the
 *  build agent sees a worktree-LOCAL relative path it can pass to tools
 *  whose sandbox checks reject paths escaping the worktree (rule 1: the
 *  sandbox refuses every path outside the worktree; the staging step is
 *  what gives the agent a path inside it). */
export interface StagedAttachment {
  /** Path relative to the worktree (e.g. `references/screenshot.png`). */
  relPath: string
  /** Absolute path inside the worktree. */
  absPath: string
  /** MIME type carried over from the source reference. */
  mime: string
  /** Original filename (when present), preserved verbatim before staging. */
  originalFilename?: string
}

/** Subdirectory under each build worktree where staged user-contract
 *  attachments live. Single source for build-reference staging. */
export const STAGED_REFERENCES_SUBDIR = "references"

/** The same two names are used for publishing and finding an earlier staged copy. */
export function stagedFilenames(input: Pick<Reference, "sha" | "mime" | "filename">, index = 0) {
  const primary = displayFilename({ ...input, index })
  return [primary, contentAddressedDisplayFilename(primary, input.sha)] as const
}

function contentAddressedDisplayFilename(filename: string, sha: string): string {
  const ext = path.extname(filename)
  const stem = filename.slice(0, filename.length - ext.length)
  return `${stem}-${sha.slice(0, 8)}${ext}`
}

export function hasNodeErrorCode(error: unknown, code: string): boolean {
  return typeof error === "object" && error !== null && "code" in error && (error as { code?: unknown }).code === code
}

/** Render a markdown bullet list of staged attachment paths for the
 *  build agent's user message — appended alongside / instead of the URL
 *  reference list when staging happened. */
export function renderStagedList(staged: readonly StagedAttachment[]): string {
  if (staged.length === 0) return ""
  const lines = staged
    .map(
      (s) => `- \`${s.relPath}\` — ${s.mime}` + (s.originalFilename ? ` (originally \`${s.originalFilename}\`)` : ""),
    )
    .join("\n")
  return (
    `\n\n## Staged Reference Files (already inside this worktree)\n` +
    `These files were copied here so you can pass them to tools that reject paths outside the worktree.\n` +
    `Use the relative paths verbatim — do NOT \`cp\` them again to other locations.\n${lines}`
  )
}

export const displayFilename = attachmentDisplayFilename

/** Extract the stored filename (`<sha>.<ext>`) from a reference URL. */
export const nameFromUrl = attachmentNameFromUrl

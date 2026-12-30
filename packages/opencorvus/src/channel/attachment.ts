import { NamedError } from "@opencorvus-ai/util/error"
import { currentRuntimeProcessOccurrence, observeRuntimeProcessOccurrence } from "@/runtime/process-occurrence"
import { Identifier } from "@/id/id"
import { Global } from "@/global"
import { Config } from "@/config/config"
import { parseValidMimeType } from "@/storage/attachment-names"
import { CANONICAL_RAW_BASE64_PATTERN } from "@/util/base64"
import { isLoopbackHost } from "@/sandbox/network-proxy"
import { channelServiceBase } from "@opencorvus-ai/channel-config"
import { createHmac, randomUUID, timingSafeEqual } from "node:crypto"
import * as fs from "node:fs/promises"
import path from "node:path"
import z from "zod"

function attachmentRoot() {
  return path.join(Global.Path.data, "channel-attachments")
}
const lifetime = 1000 * 60 * 60 * 24

// RFC 9110 tokens and quoted strings, restricted to ASCII for response headers.
// Check the wire spelling before the shared parser trims and compares parameters.
const httpToken = /[!#$%&'*+.^_`|~0-9A-Za-z-]+/.source
const quotedString = /"(?:[\t\x20\x21\x23-\x5b\x5d-\x7e]|\\[\t\x20-\x7e])*"/.source
const mediaType = new RegExp(`^${httpToken}/${httpToken}(?:[ \\t]*;[ \\t]*${httpToken}=(?:${httpToken}|${quotedString}))*$`)
const AttachmentMediaType = z.string().min(1).regex(/\S/).refine(
  value => mediaType.test(value) && parseValidMimeType(value) !== undefined,
  "Channel attachment mime must be an ASCII media type with valid parameters",
)

function metadataSchema(id: string) {
  return z
    .object({
      filename: z.string(),
      mime: AttachmentMediaType,
      file: z.string().refine((file) => path.basename(file) === file && file.startsWith(`${id}.`), {
        message: `Channel attachment metadata blob must be a file owned by ${id}`,
      }),
      expires_at: z.number().int().positive(),
    })
    .strict()
}

const AttachmentID = Identifier.schema("attachment").refine((id) => path.basename(id) === id, {
  message: "Channel attachment ID must be one path segment",
})

type CleanupResidue = {
  path: string
  exists: boolean | null
}

const RawBase64 = z
  .string()
  .min(2)
  .regex(CANONICAL_RAW_BASE64_PATTERN, "Channel attachment input: invalid base64 payload")
  .meta({
    contentEncoding: "base64",
    description:
      "Canonical raw base64 payload (standard alphabet, optional canonical '=' or '==' padding, and zeroed trailing bits).",
  })

export namespace ChannelAttachment {
  export class CleanupError extends AggregateError {
    override readonly name = "ChannelAttachmentCleanupError"

    constructor(
      failures: unknown[],
      public readonly residue: CleanupResidue,
      options?: ErrorOptions,
    ) {
      super(failures, `Channel attachment cleanup failed for ${residue.path}`, options)
    }
  }

  export class PublicationError extends AggregateError {
    override readonly name = "ChannelAttachmentPublicationError"

    constructor(
      cause: unknown,
      cleanupFailure: unknown,
      public readonly residue: CleanupResidue,
      public readonly staging: string,
    ) {
      super([cause, cleanupFailure], "Channel attachment publication failed and staging cleanup also failed", {
        cause,
      })
    }
  }

  export const ConfigError = NamedError.create(
    "ChannelAttachmentConfigError",
    z.object({
      message: z.string(),
    }),
  )

  export const Input = z
    .object({
      filename: z
        .string()
        .min(1)
        .regex(/\S/, "Channel attachment filename must contain non-whitespace text")
        .refine((value) => !/[\u0000-\u001f\u007f]/.test(value), "Channel attachment filename must not contain control characters")
        .trim(),
      mime: AttachmentMediaType,
      data: RawBase64,
    })
    .strict()

const SAFE_CHANNEL_ATTACHMENT_MIMES = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
  "application/pdf",
  "text/plain",
])

  export async function create(raw: z.input<typeof Input>) {
    const input = Input.parse(raw)
    const normalizedMime = input.mime.split(";")[0]?.trim().toLowerCase() ?? ""
    if (!SAFE_CHANNEL_ATTACHMENT_MIMES.has(normalizedMime)) {
      throw new z.ZodError([
        {
          code: "custom",
          path: ["mime"],
          message: `Channel attachment media type is not allowed: ${normalizedMime || input.mime}`,
        },
      ])
    }
    const base = await publicUrl()
    if (!base) {
      throw new ConfigError({
        message: "No public URL configured. Set OPENCORVUS_PUBLIC_URL or config.server.publicUrl.",
      })
    }
    const now = Date.now()
    await reconcile(now)
    const id = Identifier.ascending("attachment")
    const ext = suffix(input.filename, input.mime)
    const file = `${id}${ext}`
    const expires = now + lifetime
    const target = attachmentDirectory(id)
    const owner = currentRuntimeProcessOccurrence()
    const identity = Buffer.from(owner.processInstanceID).toString("base64url")
    // Identity is part of the atomic mkdir, including crashes before the first write.
    const root = attachmentRoot()
    const staging = path.join(root, "." + id + ".staging-" + randomUUID() + "." + owner.pid + "." + identity)
    await fs.mkdir(staging, { recursive: false, mode: 0o700 })
    try {
      await fs.writeFile(path.join(staging, file), Buffer.from(input.data, "base64"), { mode: 0o600 })
      await fs.writeFile(
        path.join(staging, "metadata.json"),
        JSON.stringify({
          filename: input.filename,
          mime: input.mime,
          file,
          expires_at: expires,
        }),
        { mode: 0o600 },
      )
      await fs.rename(staging, target)
    } catch (cause) {
      try {
        await fs.rm(staging, { recursive: true, force: true })
      } catch (cleanupFailure) {
        throw new PublicationError(cause, cleanupFailure, await inspectResidue(staging), staging)
      }
      throw cause
    }
    const token = sign(id, expires)
    const targetUrl = new URL(`${base}/`)
    targetUrl.pathname = `${targetUrl.pathname.replace(/\/+$/, "")}/channel/attachment/${id}`
    if (token) {
      targetUrl.searchParams.set("e", String(expires))
      targetUrl.searchParams.set("s", token)
    }
    const url = targetUrl.toString()
    return {
      id,
      url,
      mime: input.mime,
      filename: input.filename,
      expires_at: expires,
    }
  }

  export async function get(id: string) {
    if (!AttachmentID.safeParse(id).success) return
    const meta = await readMeta(id)
    const target = attachmentDirectory(id)
    if (!meta) {
      if (await pathExists(target)) await removeCommitted(target)
      return
    }
    if (meta.expires_at <= Date.now()) {
      await removeCommitted(target)
      return
    }
    try {
      return {
        ...meta,
        bytes: await fs.readFile(path.join(target, meta.file)),
      }
    } catch (cause) {
      if (!isEnoent(cause)) throw cause
      await removeCommitted(target)
      return
    }
  }

  export async function authorize(id: string, expires: string | null, token: string | null) {
    if (!AttachmentID.safeParse(id).success) return false
    if (!secret()) return true
    const stamp = Number(expires)
    if (!token || !Number.isFinite(stamp)) return false
    const expected = sign(id, stamp)
    const left = Buffer.from(expected)
    const right = Buffer.from(token)
    if (left.length !== right.length || !timingSafeEqual(left, right)) return false
    if (stamp < Date.now()) {
      await removeExpired(id, Date.now())
      return false
    }
    return true
  }

  // Advance one directory page per wave of concurrent publishers. A shared
  // cursor avoids repeatedly inspecting the first live entries in a large store.
  const pageSize = 16
  let cursor: Awaited<ReturnType<typeof fs.opendir>> | undefined
  let cursorRoot: string | undefined
  let sweep: Promise<number> | undefined

  function reconcile(now: number) {
    return (sweep ??= reconcilePage(now).finally(() => {
      sweep = undefined
    }))
  }

  async function reconcilePage(now: number) {
    const root = attachmentRoot()
    await fs.mkdir(root, { recursive: true, mode: 0o700 })
    if (process.platform !== "win32") await fs.chmod(root, 0o700)
    if (cursor && cursorRoot !== root) {
      await cursor.close().catch(() => {})
      cursor = undefined
      cursorRoot = undefined
    }
    if (!cursor) {
      cursor = await fs.opendir(root, { bufferSize: pageSize })
      cursorRoot = root
    }
    const entries: string[] = []
    try {
      for (let i = 0; i < pageSize; i++) {
        const item = await cursor.read()
        if (!item) {
          const completed = cursor
          cursor = undefined
          cursorRoot = undefined
          await completed.close()
          break
        }
        if (item.isDirectory()) entries.push(item.name)
      }
    } catch (error) {
      await cursor?.close().catch(() => {})
      cursor = undefined
      cursorRoot = undefined
      throw error
    }
    const results = await Promise.allSettled(
      entries.map(async (name) => {
        if (name.startsWith("att_") && AttachmentID.safeParse(name).success) return removeExpired(name, now)
        const match = /^\.(att_[\w-]+)\.staging-([a-f0-9-]{36})(?:\.(\d+)\.([\w-]+))?$/.exec(name)
        if (!match || !AttachmentID.safeParse(match[1]).success) return false
        const target = path.join(root, name)
        if (match[3] && match[4]) {
          const state = observeRuntimeProcessOccurrence({
            pid: Number(match[3]),
            occurrenceID: match[2]!,
            processInstanceID: Buffer.from(match[4], "base64url").toString(),
          })
          if (state !== "dead_or_reused") return false
        } else {
          // Pre-ownership staging is abandoned only beyond the full publication lifetime.
          const stat = await fs.lstat(target).catch((error) => {
            if (!isEnoent(error)) throw error
          })
          if (!stat?.isDirectory() || stat.mtimeMs + lifetime > now) return false
        }
        await removeCommitted(target)
        return true
      }),
    )
    const failures = results.flatMap((result) => (result.status === "rejected" ? [result.reason] : []))
    if (failures.length) throw new AggregateError(failures, "Channel attachment reconciliation failed")
    return entries.length
  }

  async function removeExpired(id: string, now: number) {
    const meta = await readMeta(id)
    const target = attachmentDirectory(id)
    if (!meta) {
      if (await pathExists(target)) await removeCommitted(target)
      return false
    }
    if (meta.expires_at > now) return false
    await removeCommitted(target)
    return true
  }

  async function readMeta(id: string) {
    let raw: string
    try {
      raw = await fs.readFile(path.join(attachmentDirectory(id), "metadata.json"), "utf8")
    } catch (cause) {
      if (isEnoent(cause)) return
      throw cause
    }
    try {
      return metadataSchema(id).parse(JSON.parse(raw))
    } catch {
      await removeCommitted(attachmentDirectory(id))
      return
    }
  }

  async function removeCommitted(target: string) {
    try {
      await fs.rm(target, { recursive: true, force: true })
    } catch (cause) {
      throw new CleanupError([cause], await inspectResidue(target), { cause })
    }
  }

  async function inspectResidue(target: string): Promise<CleanupResidue> {
    try {
      await fs.lstat(target)
      return { path: target, exists: true }
    } catch (cause) {
      if (isEnoent(cause)) return { path: target, exists: false }
      return { path: target, exists: null }
    }
  }

  async function pathExists(target: string) {
    const residue = await inspectResidue(target)
    if (residue.exists === null) throw new Error(`Channel attachment path could not be inspected: ${target}`)
    return residue.exists
  }

  function attachmentDirectory(id: string) {
    return path.join(attachmentRoot(), id)
  }

  function isEnoent(cause: unknown): cause is NodeJS.ErrnoException {
    return (cause as NodeJS.ErrnoException | undefined)?.code === "ENOENT"
  }
}

function validatePublicBaseUrl(raw: string): string {
  const normalized = channelServiceBase(raw.trim())
  if (!normalized) {
    throw new ChannelAttachment.ConfigError({
      message: "Configured public URL must be an absolute http:// or https:// base URL without credentials, query string, or fragment.",
    })
  }
  return normalized
}

async function publicUrl() {
  const direct = text(process.env.OPENCORVUS_PUBLIC_URL)
  if (direct) return validatePublicBaseUrl(direct)
  const config = await Config.get()
  const configured = text(config.server?.publicUrl)
  if (configured) return validatePublicBaseUrl(configured)
  const current = text(process.env.OPENCORVUS_SERVER_URL)
  if (!current) return
  try {
    const url = new URL(current)
    if (isLoopbackHost(url.hostname)) return
    return validatePublicBaseUrl(url.origin)
  } catch {
    return
  }
}

function trim(value: string) {
  return value.replace(/\/+$/, "")
}

function secret() {
  return text(process.env.OPENCORVUS_PUBLIC_URL_SECRET, process.env.OPENCORVUS_SERVER_PASSWORD)
}

function sign(id: string, expires: number) {
  const key = secret()
  if (!key) return ""
  return createHmac("sha256", key).update(`${id}:${expires}`).digest("hex")
}

const SAFE_ATTACHMENT_EXT_RE = /^\.[A-Za-z0-9]{1,16}$/

function suffix(filename: string, mime: string) {
  const base = filename.split(/[\\/]/).pop() ?? ""
  const ext = path.extname(base).trim()
  if (SAFE_ATTACHMENT_EXT_RE.test(ext)) return ext.toLowerCase()
  if (mime === "image/png") return ".png"
  if (mime === "image/jpeg") return ".jpg"
  if (mime === "image/webp") return ".webp"
  return ".bin"
}

function text(...values: Array<unknown>) {
  for (const value of values) {
    if (typeof value === "string" && value.trim()) return value.trim()
  }
  return undefined
}

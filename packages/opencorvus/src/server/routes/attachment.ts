import { Hono } from "hono"
import { describeRoute, resolver } from "hono-openapi"
import { validator } from "@/server/validator"
import { HttpEmptyQuery } from "../query-schema"
import { resolveRequestProjectDirectory, selectProjectDirectory } from "../directory"
import { BAD_REQUEST_SCHEMA, badRequestBody, errors, namedErrorResponse } from "../error"
import * as fs from "node:fs/promises"
import path from "node:path"
import z from "zod"
import { AttachmentUploadReceipt } from "@/engine/upload-schema"
import { isPathAllowed } from "@/file/paths"
import { Instance } from "@/project/instance"
import { Project } from "@/project/project"
import { Filesystem } from "@/util/filesystem"
import { AttachmentStore } from "@/storage/attachment-store"
import { NotFoundError } from "@/storage/db"
import { operatorAccess } from "./global-conversations"
import { formatContentDisposition } from "../content-disposition"
import { lazy } from "@opencorvus-ai/util/lazy"
import {
  ATTACHMENT_IMAGE_VARIANTS,
  AttachmentDownloadFilenameSchema,
  DIRECTORY_REFERENCE_MIME,
  DirectoryReferenceManifestSchema,
} from "@opencorvus-ai/transport-protocol"
import { WORK_ARTIFACT_PROFILE_IDS, WorkArtifactProfileRegistry } from "@/work-artifact/profile-registry"
import { NamedError } from "@opencorvus-ai/util/error"
import { textContentType } from "@opencorvus-ai/util/text-decoding"

const attachmentStorageFailure = {
  description: "Attachment storage failure",
  content: { "application/json": { schema: resolver(NamedError.Unknown.Schema) } },
}

const binaryMediaType = "application/octet-stream"

const AttachmentUploadQuery = z
  .object({
    filename: AttachmentDownloadFilenameSchema,
  })
  .strict()

const DirectoryReferenceInput = z.strictObject({
  path: z
    .string()
    .min(1)
    .max(32_768)
    .refine((value) => value.trim().length > 0, { message: "Directory path must not be blank" }),
})

const DirectoryReference = AttachmentUploadReceipt.extend({
  kind: z.literal("folder"),
  path: z.string().min(1),
})

const INLINE_SOURCE_MIMES = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
  "image/bmp",
  "application/pdf",
  "text/plain",
  "text/markdown",
  "text/csv",
  "application/json",
  "audio/mpeg",
  "audio/wav",
  "audio/webm",
  "audio/ogg",
  "video/mp4",
  "video/webm",
  "video/quicktime",
])

const OFFICE_SOURCE_MIMES = new Set(WORK_ARTIFACT_PROFILE_IDS.flatMap((id) => WorkArtifactProfileRegistry.require(id).mimeTypes))

function attachmentHeaders(name: string, reference: AttachmentStore.Reference, bytes: Uint8Array, downloadFilename?: string) {
  const mediaType = reference.mime.split(";", 1)[0]!.trim().toLowerCase()
  const passive = INLINE_SOURCE_MIMES.has(mediaType)
  const inline = downloadFilename === undefined && passive
  const mime = passive || OFFICE_SOURCE_MIMES.has(mediaType) ? reference.mime : binaryMediaType
  const disposition = inline ? "inline" : "attachment"
  const headers: Record<string, string> = {
    "content-type": passive && mediaType.startsWith("text/") ? textContentType(bytes, mime) : mime,
    "content-length": String(reference.size),
    "cache-control": "public, max-age=31536000, immutable",
    "x-content-type-options": "nosniff",
    "content-disposition": formatContentDisposition(disposition, downloadFilename ?? reference.filename ?? name),
  }
  return headers
}

function isMissingPathError(error: unknown): boolean {
  const code = error && typeof error === "object" ? (error as { code?: unknown }).code : undefined
  return code === "ENOENT" || code === "ENOTDIR"
}

async function statFileOrMissing(abs: string) {
  try {
    const info = await fs.stat(abs)
    return info.isFile() ? info : undefined
  } catch (error) {
    if (isMissingPathError(error)) return undefined
    throw error
  }
}

async function assertExplicitAttachmentProjectBoundary(
  c: {
    req: {
      query(name: string): string | undefined
      queries?(name: string): string[] | undefined
      header(name: string): string | undefined
    }
  },
  projectID: string,
  name: string,
): Promise<void> {
  const rawDirectory = selectProjectDirectory({
    queryDirectory: c.req.query("directory"),
    queryDirectories: c.req.queries?.("directory"),
    headerDirectory: c.req.header("x-opencorvus-directory"),
  })
  if (!rawDirectory) return
  const directory = resolveRequestProjectDirectory(rawDirectory)
  const active = Instance.current()
  const expectedProjectID = active
    ? active.project.id
    : (await Project.fromDirectory(directory, { persistRegistration: false })).project.id
  if (projectID !== expectedProjectID) {
    throw new AttachmentStore.ProjectBoundaryError({
      url: `/attachment/${projectID}/${name}`,
      actualProjectID: projectID,
      expectedProjectID,
      message: `attachment belongs to project ${projectID}, expected ${expectedProjectID}: /attachment/${projectID}/${name}`,
    })
  }
}

/**
 * GET /attachment/:projectID/:name
 * Serves a content-addressed attachment previously written by AttachmentStore.
 * Content-Type comes from the verified publication receipt; missing text charset
 * uses the common BOM/UTF-8 encoding contract. Only the supported
 * passive media types are inline; Office sources retain their declared type for
 * download. Other sources, including active SVG, are download-only octet-streams.
 * 404 when the project or file is unknown — no fallback lookups.
 */
const AttachmentProjectDirectoryQuery = z.strictObject({
  directory: z
    .string()
    .optional()
    .meta({
      description:
        "Optional project directory boundary selector. When supplied, reads targeting another project return 403 AttachmentProjectBoundaryError.",
    }),
})

const AttachmentProjectDirectoryHeader = z.object({
  "x-opencorvus-directory": z
    .string()
    .optional()
    .meta({
      description:
        "Optional project directory boundary selector header. When supplied, reads targeting another project return 403 AttachmentProjectBoundaryError.",
    }),
})

function hasWildcardIfNoneMatch(header: string | undefined): boolean {
  if (!header) return false
  return header.split(",").some((token) => token.trim() === "*")
}

function notModifiedAttachmentResponse(): Response {
  return new Response(null, {
    status: 304,
    headers: {
      "cache-control": "public, max-age=31536000, immutable",
      "x-content-type-options": "nosniff",
    },
  })
}

export const AttachmentRoutes = lazy(() =>
  new Hono()
    .post(
      "/directory-reference",
      describeRoute({
        summary: "Reference a local directory",
        description:
          "Validate one local directory and store a canonical reference manifest without enumerating or uploading descendants.",
        operationId: "attachment.createDirectoryReference",
        responses: {
          200: {
            description: "Stored directory reference",
            content: { "application/json": { schema: resolver(DirectoryReference) } },
          },
          ...errors(400),
          409: {
            description: "The canonical original is already published with another media type",
            content: { "application/json": { schema: resolver(AttachmentStore.MediaTypeConflictError.Schema) } },
          },
        },
      }),
      validator("query", HttpEmptyQuery),
      validator("json", DirectoryReferenceInput),
      async (c) => {
        const selectedPath = c.req.valid("json").path
        const resolvedInput = path.isAbsolute(selectedPath)
          ? path.resolve(selectedPath)
          : path.resolve(Instance.directory, selectedPath)
        let canonicalPath: string
        let info: Awaited<ReturnType<typeof fs.stat>>
        try {
          canonicalPath = await fs.realpath(resolvedInput)
          info = await fs.stat(canonicalPath)
        } catch {
          return c.json(badRequestBody("Directory reference path is not readable"), 400)
        }
        if (!info.isDirectory()) return c.json(badRequestBody("Directory reference path is not a directory"), 400)
        if (!(await isPathAllowed(canonicalPath))) {
          return c.json(badRequestBody("Directory reference path escapes the active project workspace"), 400)
        }
        const filename = path.basename(canonicalPath)
        if (!filename) return c.json(badRequestBody("Directory reference path has no display name"), 400)
        const manifest = Buffer.from(JSON.stringify(
          DirectoryReferenceManifestSchema.parse({ version: 1, kind: "directory", path: canonicalPath }),
        ), "utf8")
        await Instance.ensureRegistered()
        const reference = await AttachmentStore.write(Instance.project.id, manifest, DIRECTORY_REFERENCE_MIME, filename, c.req.raw.signal)
        return c.json(DirectoryReference.parse({ ...reference, kind: "folder", path: canonicalPath }))
      },
    )
    .post(
      "/",
      describeRoute({
        summary: "Upload a conversation attachment",
        description:
          "Store raw attachment bytes in the current project's content-addressed attachment store and return the canonical reference.",
        operationId: "attachment.create",
        requestBody: {
          required: true,
          content: {
            [binaryMediaType]: { schema: { type: "string", format: "binary" } },
            "*/*": { schema: { type: "string", format: "binary" } },
          },
        },
        responses: {
          200: {
            description: "Stored attachment reference",
            content: { "application/json": { schema: resolver(AttachmentUploadReceipt) } },
          },
          ...errors(400),
          409: {
            description: "The canonical original is already published with another media type",
            content: { "application/json": { schema: resolver(AttachmentStore.MediaTypeConflictError.Schema) } },
          },
          413: {
            description: "Uploaded attachment exceeds the maximum allowed byte size",
            content: {
              "application/json": {
                schema: resolver(
                  z.object({
                    message: z.string().describe("Human-readable maximum attachment byte limit error."),
                  }),
                ),
              },
            },
          },
          422: {
            description: "Uploaded image bytes are empty or unreadable",
            content: { "application/json": { schema: resolver(AttachmentStore.InvalidImageError.Schema) } },
          },
        },
      }),
      validator("query", AttachmentUploadQuery),
      async (c) => {
        const filename = c.req.valid("query").filename
        const rawMime = c.req.header("content-type")?.trim() ?? ""
        if (!rawMime) return c.json(badRequestBody("Attachment upload requires Content-Type"), 400)
        // The upload contract's wildcard (*/* with optional valid MIME parameters)
        // denotes opaque bytes. Persist a concrete media type so subsequent explicit
        // binary uploads have the same identity, while rejecting partial wildcards (e.g. image/*).
        const isOpaqueWildcard = /^\s*\*\/\*\s*(?:;|$)/.test(rawMime)
        const wildcardTail = isOpaqueWildcard ? rawMime.slice(rawMime.indexOf("*/*") + 3) : ""
        const candidateMime = isOpaqueWildcard ? `${binaryMediaType}${wildcardTail}` : rawMime
        if (!AttachmentStore.parseValidMimeType(candidateMime)) {
          return c.json(badRequestBody(`Invalid Content-Type media type: ${rawMime}`), 400)
        }
        const sizeLimitResponse = () =>
          c.json(
            {
              message: `Attachment exceeds maximum upload size of ${AttachmentStore.MAX_LOCAL_FILE_ATTACHMENT_BYTES} bytes`,
            },
            413,
          )
        const declaredLength = Number(c.req.header("content-length"))
        if (Number.isFinite(declaredLength) && declaredLength > AttachmentStore.MAX_LOCAL_FILE_ATTACHMENT_BYTES) {
          return sizeLimitResponse()
        }
        const bytes = Buffer.from(await c.req.arrayBuffer())
        if (bytes.byteLength > AttachmentStore.MAX_LOCAL_FILE_ATTACHMENT_BYTES) {
          return sizeLimitResponse()
        }
        const mime = isOpaqueWildcard ? binaryMediaType : rawMime
        await Instance.ensureRegistered()
        const reference = await AttachmentStore.writeUserUpload(Instance.project.id, bytes, mime, filename, c.req.raw.signal)
        return c.json(AttachmentUploadReceipt.parse(reference))
      },
    )
    .delete(
      "/:projectID/:name",
      describeRoute({
        summary: "Delete an unreferenced published attachment",
        description:
          "Requires authenticated operator access and the owning project directory. Retry the same request for pending cleanup.",
        operationId: "attachment.delete",
        security: operatorAccess.security,
        responses: {
          200: {
            description: "Physical deletion receipt or retryable cleanup with the blocked phase and bytes freed",
            content: { "application/json": { schema: resolver(AttachmentStore.DeletionReceipt) } },
          },
          ...operatorAccess.responses,
          ...errors(400, 404),
          409: namedErrorResponse(
            "A durable reference, concurrent binding or project deletion prevents removal",
            AttachmentStore.ReferencedError.Schema,
            Project.DurableAdmissionClosedError.Schema,
          ),
          500: attachmentStorageFailure,
        },
      }),
      operatorAccess.require,
      validator("query", HttpEmptyQuery),
      async (c) => {
        const { projectID, name } = c.req.param()
        const active = Instance.current()
        if (!active || active.project.id !== projectID) throw new NotFoundError({ message: "Attachment not found" })
        try {
          return c.json(await AttachmentStore.deletePublished({
            projectID,
            generation: active.projectGeneration,
            worktree: active.project.worktree,
            name,
            signal: c.req.raw.signal,
          }))
        } catch (error) {
          if (error instanceof AttachmentStore.ReferencedError) return c.json(error.toObject(), 409)
          throw error
        }
      },
    )
    .get(
      "/:projectID/:name/reference",
      describeRoute({
        summary: "Read a verified attachment reference",
        description: "Return the canonical original's published media, filename and byte identity for authorized previews.",
        operationId: "attachment.reference",
        responses: {
          200: {
            description: "Verified original attachment reference",
            content: { "application/json": { schema: resolver(AttachmentUploadReceipt) } },
          },
          304: { description: "Not Modified — current attachment reference matches wildcard precondition" },
          403: {
            description: "Attachment belongs to another project",
            content: {
              "application/json": {
                schema: resolver(AttachmentStore.ProjectBoundaryError.Schema),
              },
            },
          },
          404: {
            description: "Unknown attachment",
            content: { "text/plain": { schema: resolver(z.literal("Not found")) } },
          },
          500: attachmentStorageFailure,
        },
      }),
      validator("query", AttachmentProjectDirectoryQuery),
      validator("header", AttachmentProjectDirectoryHeader),
      async (c) => {
        const projectID = c.req.param("projectID")
        const name = c.req.param("name")
        if (!projectID || !name || name.includes("/") || name.includes("\\")) return c.text("Not found", 404)
        await assertExplicitAttachmentProjectBoundary(c, projectID, name)
        const abs = AttachmentStore.resolveAbsolute(projectID, name)
        if (!abs || !(await statFileOrMissing(abs))) return c.text("Not found", 404)
        const snapshot = await AttachmentStore.readVerifiedReference({
          projectID, url: `/attachment/${projectID}/${name}`, signal: c.req.raw.signal,
        })
        if (hasWildcardIfNoneMatch(c.req.header("if-none-match"))) return notModifiedAttachmentResponse()
        return c.json(AttachmentUploadReceipt.parse({ ...snapshot.reference, filename: snapshot.reference.filename ?? name }))
      },
    )
    .get(
      "/:projectID/:name",
      describeRoute({
        summary: "Fetch a task attachment",
        operationId: "attachment.get",
        responses: {
          200: {
            description: "Verified attachment bytes. Inline, Office and image representations retain their published media type.",
            content: {
              [binaryMediaType]: { schema: { type: "string", format: "binary" } },
              "*/*": { schema: { type: "string", format: "binary" } },
            },
            headers: {
              "Content-Length": { schema: { type: "integer", minimum: 0 } },
              "Content-Disposition": { description: "Inline or download filename for original bytes", schema: { type: "string" } },
              "Cache-Control": { schema: { type: "string" } },
              "X-Content-Type-Options": { schema: { type: "string", enum: ["nosniff"] } },
            },
          },
          304: { description: "Not Modified — current attachment representation matches wildcard precondition" },
          400: {
            description: "Invalid download filename, image variant, or named download combined with an image variant",
            content: { "application/json": { schema: resolver(z.union([BAD_REQUEST_SCHEMA, z.object({ message: z.string() })])) } },
          },
          403: {
            description: "Attachment belongs to another project",
            content: {
              "application/json": {
                schema: resolver(AttachmentStore.ProjectBoundaryError.Schema),
              },
            },
          },
          404: {
            description: "Unknown attachment",
            content: { "text/plain": { schema: resolver(z.literal("Not found")) } },
          },
          422: {
            description: "Image rendition cannot be generated from this attachment",
            content: {
              "application/json": {
                schema: resolver(AttachmentStore.ImageRenditionError.Schema),
              },
            },
          },
          500: attachmentStorageFailure,
        },
      }),
      validator(
        "query",
        AttachmentProjectDirectoryQuery.extend({
          download: AttachmentDownloadFilenameSchema.optional().meta({ description: "Download the verified original bytes using this caller-owned filename. Cannot be combined with variant." }),
          variant: z
            .enum(ATTACHMENT_IMAGE_VARIANTS)
            .optional()
            .meta({ description: "Select image-display for the published image's display representation, or image-preview / screenshot-browser-thumbnail for a derived rendition." }),
        }).strict(),
      ),
      validator("header", AttachmentProjectDirectoryHeader),
      async (c) => {
        const projectID = c.req.param("projectID")
        const name = c.req.param("name")
        if (!projectID || !name || name.includes("/") || name.includes("\\")) {
          return c.text("Not found", 404)
        }
        await assertExplicitAttachmentProjectBoundary(c, projectID, name)
        const { variant, download } = c.req.valid("query")
        if (download !== undefined && variant) return c.json(badRequestBody("Named downloads require the original attachment, without an image variant"), 400)
        const abs = AttachmentStore.resolveAbsolute(projectID, name)
        if (!abs || !(await statFileOrMissing(abs))) return c.text("Not found", 404)
        const snapshot = await AttachmentStore.readRepresentation(projectID, name, variant ?? "", c.req.raw.signal)
        if (hasWildcardIfNoneMatch(c.req.header("if-none-match"))) return notModifiedAttachmentResponse()
        if (snapshot instanceof Blob) {
          return new Response(snapshot, {
            headers: {
              "content-type": snapshot.type,
              "content-length": String(snapshot.size),
              "cache-control": "public, max-age=31536000, immutable",
              "x-content-type-options": "nosniff",
            },
          })
        }
        return new Response(snapshot.bytes as unknown as BodyInit, {
          status: 200,
          headers: attachmentHeaders(name, snapshot.reference, snapshot.bytes, download),
        })
      },
    ),
)

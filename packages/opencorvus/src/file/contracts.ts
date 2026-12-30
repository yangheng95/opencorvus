import { BusEvent } from "@/bus/bus-event"
import z from "zod"
import { Log } from "../util/log"
import { NamedError } from "@opencorvus-ai/util/error"
import { FileWriteConflictError } from "./content-revision"

export const log = Log.create({ service: "file" })
/** Upper bound for inline JSON/base64 payloads returned by `File.read` / `File.readSource`; larger files stay binary metadata and stream via `/file/download`. */
export const MAX_INLINE_READ_BYTES = 16 * 1024 * 1024
export const FILE_INDEX_CACHE_TTL_MS = 5_000

export const Info = z
  .object({
    path: z.string(),
    added: z.number().int(),
    removed: z.number().int(),
    status: z.enum(["added", "deleted", "modified", "conflicted"]),
  })
  .meta({
    ref: "File",
  })

export type Info = z.infer<typeof Info>

const EntryKind = z.enum(["file", "directory", "symlink"])
const EntryIdentity = z.string().min(1)

export const Node = z
  .object({
    formatWarning: z.string().optional(),
    name: z.string(),
    path: z.string(),
    absolute: z.string(),
    type: z.enum(["file", "directory"]),
    ignored: z.boolean(),
    entryKind: EntryKind,
    entryIdentity: EntryIdentity,
  })
  .meta({
    ref: "FileNode",
  })
export type Node = z.infer<typeof Node>

export const ListingNode = Node.extend({ directoryTarget: z.boolean() }).meta({ ref: "FileListingNode" })
export type ListingNode = z.infer<typeof ListingNode>

export const ContentRevision = z
  .string()
  .regex(/^[a-f0-9]{64}$/)
  .describe("Opaque revision of the exact loaded file bytes and canonical physical resource identity.")

export const Content = z
  .object({
    formatWarning: z.string().optional(),
    type: z.enum(["text", "binary"]),
    content: z.string(),
    sizeBytes: z.number().int().nonnegative().optional().describe("Size in bytes of a file classified as binary."),
    decodeFailureEncoding: z.string().optional(),
    displayName: z.string().optional().describe("Canonical attachment display name for project-scoped file content."),
    revision: ContentRevision.optional(),
    resourceID: z.string().regex(/^[a-f0-9]{64}$/).optional()
      .describe("Opaque identity of the canonical resource for editable project text, independent of its bytes."),
    entryIdentity: z.string().min(1).optional()
      .describe("Physical entry identity of the project file for optimistic concurrency checks."),
    diff: z.string().optional(),
    patch: z
      .object({
        oldFileName: z.string(),
        newFileName: z.string(),
        oldHeader: z.string().optional(),
        newHeader: z.string().optional(),
        hunks: z.array(
          z.object({
            oldStart: z.number(),
            oldLines: z.number(),
            newStart: z.number(),
            newLines: z.number(),
            lines: z.array(z.string()),
          }),
        ),
        index: z.string().optional(),
      })
      .optional(),
    encoding: z.literal("base64").optional(),
    mimeType: z.string().optional(),
  })
  .meta({
    ref: "FileContent",
  })
export type Content = z.infer<typeof Content>

export const UploadFile = z
  .object({
    name: z.string().min(1),
    contentBase64: z.string(),
    mimeType: z.string().optional(),
  })
  .strict()
export type UploadFile = z.infer<typeof UploadFile>

export const UploadRequest = z
  .object({
    targetDir: z.string(),
    files: UploadFile.array().min(1),
  })
  .strict()
export type UploadRequest = z.infer<typeof UploadRequest>

export const UploadResult = z.object({
  name: z.string(),
  path: z.string(),
  bytes: z.number().int().nonnegative(),
})
export type UploadResult = z.infer<typeof UploadResult>

export type UploadPublicationResidue = {
  path: string
  exists: boolean | null
}

export class UploadPublicationError extends AggregateError {
  override readonly name = "FileUploadPublicationError"

  constructor(
    cause: unknown,
    cleanupFailures: unknown[],
    public readonly residue: UploadPublicationResidue[],
  ) {
    super([cause, ...cleanupFailures], "File upload failed and cleanup left observable residue", { cause })
  }
}

export class CopyPublicationError extends AggregateError {
  override readonly name = "FileCopyPublicationError"

  constructor(
    cause: unknown,
    cleanupFailures: unknown[],
    public readonly residue: UploadPublicationResidue[],
  ) {
    super([cause, ...cleanupFailures], "File copy failed and cleanup left observable residue", { cause })
  }
}

export const CreateRequest = z.discriminatedUnion("type", [
  z
    .object({
      path: z.string(),
      type: z.literal("file"),
      content: z.string().optional(),
    })
    .strict(),
  z
    .object({
      path: z.string(),
      type: z.literal("directory"),
    })
    .strict(),
])
export type CreateRequest = z.infer<typeof CreateRequest>

export const DeleteRequest = z
  .object({
    path: z.string(),
    expectedEntryIdentity: EntryIdentity,
    expectedEntryKind: EntryKind,
  })
  .strict()
export type DeleteRequest = z.infer<typeof DeleteRequest>

export const MoveRequest = DeleteRequest.extend({
  newPath: z.string(),
}).strict()
export type MoveRequest = z.infer<typeof MoveRequest>

export const CopyRequest = z
  .object({
    path: z.string(),
    newPath: z.string(),
  })
  .strict()
export type CopyRequest = z.infer<typeof CopyRequest>

export const MoveResult = z.object({
  previousPath: z.string(),
  path: z.string(),
  node: Node,
})
export type MoveResult = z.infer<typeof MoveResult>

export const CopyResult = z.object({
  sourcePath: z.string(),
  path: z.string(),
  node: Node,
})
export type CopyResult = z.infer<typeof CopyResult>

export const DeleteResult = z.object({
  path: z.string(),
})
export type DeleteResult = z.infer<typeof DeleteResult>

export const UploadInvalidTargetError = NamedError.create(
  "FileUploadInvalidTargetError",
  z.object({
    targetDir: z.string(),
    message: z.string(),
  }),
)

export const UploadInvalidNameError = NamedError.create(
  "FileUploadInvalidNameError",
  z.object({
    name: z.string(),
    message: z.string(),
  }),
)

export const UploadInvalidContentError = NamedError.create(
  "FileUploadInvalidContentError",
  z.object({
    name: z.string(),
    message: z.string(),
  }),
)

export const UploadConflictError = NamedError.create(
  "FileUploadConflictError",
  z.object({
    path: z.string(),
    message: z.string(),
  }),
)

export const InvalidPathError = NamedError.create(
  "FileInvalidPathError",
  z.object({
    path: z.string(),
    message: z.string(),
    reason: z.enum(["read_only", "managed_attachment"]).optional(),
  }),
)

export const EntryNotFoundError = NamedError.create(
  "FileNotFoundError",
  z.object({
    path: z.string(),
    message: z.string(),
  }),
)

export const ConflictError = NamedError.create(
  "FileConflictError",
  z.object({
    path: z.string(),
    message: z.string(),
  }),
)

export const EntryChangedError = NamedError.create(
  "FileEntryChangedError",
  z.object({ path: z.string(), message: z.string() }),
)

export const WriteConflictError = FileWriteConflictError

export const Event = {
  Edited: BusEvent.define(
    "file.edited",
    z.object({
      file: z.string(),
      resourceID: z.string().min(1).optional(),
      processAuthority: z.discriminatedUnion("kind", [
        z.object({ kind: z.literal("host"), cwd: z.string().min(1) }).strict(),
        z.object({ kind: z.literal("task"), taskID: z.string().min(1), cwd: z.string().min(1) }).strict(),
      ]),
    }),
  ),
}

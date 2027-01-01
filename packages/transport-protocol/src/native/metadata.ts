import { z } from "zod"

/** Composer attachment cardinality is one shared client/server data contract. */
export const COMPOSER_FILE_ATTACHMENT_LIMIT = 10

export const COMPOSER_FOLDER_ATTACHMENT_LIMIT = 3

export const LOCAL_DIRECTORY_REFERENCE_MIME = "application/x-directory"

export const DIRECTORY_REFERENCE_MIME = "application/vnd.opencorvus.directory-reference+json"

export const DirectoryReferenceManifestSchema = z
  .object({
    version: z.literal(1),
    kind: z.literal("directory"),
    path: z.string().min(1),
  })
  .strict()

export const LOCAL_FILE_CONTEXT_METADATA_KEY = "local_file_context"

export const LocalFileContextMetadataSchema = z
  .object({
    version: z.literal(1),
    captureID: z.string().min(1),
    kind: z.enum(["file", "directory"]),
  })
  .strict()

export type LocalFileContextMetadata = z.infer<typeof LocalFileContextMetadataSchema>

export const RUNTIME_CONTEXT_METADATA_KEY = "runtime_context"

export const RuntimeContextMetadataSchema = z
  .object({
    version: z.literal(1),
    kind: z.enum(["calendar", "skills_catalog", "skills_delta", "continued_user_input", "project_memory", "scheduler_execution"]),
    snapshot: z.string().min(1),
  })
  .strict()

export type RuntimeContextMetadata = z.infer<typeof RuntimeContextMetadataSchema>

import { classifyEntryBasename } from "@opencorvus-ai/util/entry-basename"
import { z } from "zod"

// ── Artifact Space (cross-session aggregated deliverables & interactive artifacts) ──

export const ARTIFACT_SPACE_CATEGORIES = [
  "document",
  "presentation",
  "spreadsheet",
  "chart_dashboard",
  "code_diff",
  "interactive_app",
  "media",
  "file",
  "screenshot",
] as const

export const ArtifactSpaceCategory = z.enum(ARTIFACT_SPACE_CATEGORIES)
export type ArtifactSpaceCategory = z.infer<typeof ArtifactSpaceCategory>

export const ArtifactSpaceSourceKind = z.enum(["work_office", "interactive", "task_resource", "session_file"])
export type ArtifactSpaceSourceKind = z.infer<typeof ArtifactSpaceSourceKind>

export const ArtifactSpaceOwnerKind = z.enum(["chat", "work", "mission", "task"])
export type ArtifactSpaceOwnerKind = z.infer<typeof ArtifactSpaceOwnerKind>

export const ArtifactSpaceSort = z.enum(["newest", "updated", "name"])
export type ArtifactSpaceSort = z.infer<typeof ArtifactSpaceSort>

export const ARTIFACT_SPACE_SUBTITLE_METRIC_KINDS = [
  "slides",
  "metrics",
  "views",
  "cells",
  "rows",
  "bars",
  "items",
  "nodes",
  "edges",
  "features",
] as const

export const ArtifactSpaceSubtitleMetricKind = z.enum(ARTIFACT_SPACE_SUBTITLE_METRIC_KINDS)
export type ArtifactSpaceSubtitleMetricKind = z.infer<typeof ArtifactSpaceSubtitleMetricKind>

export const ArtifactSpaceSubtitleMetric = z
  .object({
    kind: ArtifactSpaceSubtitleMetricKind,
    count: z.number().int().nonnegative(),
  })
  .strict()
export type ArtifactSpaceSubtitleMetric = z.infer<typeof ArtifactSpaceSubtitleMetric>

const ArtifactSpaceSHA256 = z.string().regex(/^[a-f0-9]{64}$/)
const PORTABLE_SEGMENT_RE = /^(?:[A-Za-z0-9]|[A-Za-z0-9][A-Za-z0-9._-]{0,253}[A-Za-z0-9])$/
const CANONICAL_ARRAY_INDEX_RE = /^(?:0|[1-9][0-9]*)$/
const RFC6838_MEDIA_TYPE_RE = /^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/

const ArtifactSpaceTaskTreeName = z
  .string()
  .min(1)
  .refine(
    (value) => PORTABLE_SEGMENT_RE.test(value) && classifyEntryBasename(value, true) === "valid",
    "must be one cross-platform portable path segment",
  )
  .refine(
    (value) => !(CANONICAL_ARRAY_INDEX_RE.test(value) && Number(value) < 0xffff_ffff),
    "numeric array-index names cannot preserve canonical UTF-8 object-key order",
  )
  .refine(
    (value) => !Object.prototype.hasOwnProperty.call(Object.prototype, value),
    "JavaScript object prototype names cannot be portable record keys",
  )
  .refine((value) => value.toLowerCase() !== "manifest.json", "manifest.json is reserved for the snapshot manifest")

const ArtifactSpaceTaskRelativePath = z
  .string()
  .min(1)
  .refine((value) => {
    if (value.includes("\0") || value.includes("\\") || value.startsWith("/") || value.endsWith("/")) return false
    if (/^[A-Za-z]:/.test(value)) return false
    const segments = value.split("/")
    return segments.every((segment) => segment.length > 0 && segment !== "." && segment !== ".." && classifyEntryBasename(segment, true) === "valid")
  }, "must be one canonical project-relative POSIX path")

const ArtifactSpaceTaskMediaType = z
  .string()
  .regex(RFC6838_MEDIA_TYPE_RE, "must be one normalized lowercase RFC 6838 registered media type without parameters")
  .refine(
    (value) => value.split("/").every((part) => part.length <= 127),
    "Internet media type and subtype names must each contain at most 127 characters",
  )

export const ArtifactSpaceTaskSnapshotIdentity = z
  .object({
    schema_version: z.literal(2),
    project_id: z.string().min(1),
    task_id: z.string().min(1),
    snapshot_id: z.string().uuid(),
    manifest_sha256: ArtifactSpaceSHA256,
  })
  .strict()
export type ArtifactSpaceTaskSnapshotIdentity = z.infer<typeof ArtifactSpaceTaskSnapshotIdentity>

export const ArtifactSpaceTaskResourceRef = z
  .object({
    snapshot: ArtifactSpaceTaskSnapshotIdentity,
    tree: ArtifactSpaceTaskTreeName,
    path: ArtifactSpaceTaskRelativePath,
    media_type: ArtifactSpaceTaskMediaType,
    bytes: z.number().int().nonnegative(),
    sha256: ArtifactSpaceSHA256,
  })
  .strict()
export type ArtifactSpaceTaskResourceRef = z.infer<typeof ArtifactSpaceTaskResourceRef>

export const ArtifactSpaceTaskResourceLocatorPayload = z
  .object({
    source: z.literal("task_artifact_resource"),
    ref: ArtifactSpaceTaskResourceRef,
  })
  .strict()
export type ArtifactSpaceTaskResourceLocatorPayload = z.infer<typeof ArtifactSpaceTaskResourceLocatorPayload>

export const ArtifactSpaceDownloadTarget = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("attachment"),
      url: z.string().min(1),
      mime: z.string().min(1),
      filename: z.string().min(1).optional(),
      bytes: z.number().int().nonnegative().optional(),
      sha: z.string().min(1).optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("task_resource"),
      taskID: z.string().min(1),
      locator: ArtifactSpaceTaskResourceLocatorPayload,
      filename: z.string().min(1),
      mime: z.string().min(1),
      bytes: z.number().int().nonnegative().optional(),
    })
    .strict(),
])
export type ArtifactSpaceDownloadTarget = z.infer<typeof ArtifactSpaceDownloadTarget>

export const ArtifactSpaceLocator = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("interactive"),
      sessionID: z.string().min(1),
      artifactID: z.string().min(1),
      renderer: z.string().min(1),
      messageID: z.string().min(1),
    })
    .strict(),
  z
    .object({
      kind: z.literal("task_resource"),
      taskID: z.string().min(1),
      locator: ArtifactSpaceTaskResourceLocatorPayload,
      path: z.string().min(1),
      mediaType: z.string().min(1),
    })
    .strict(),
  z
    .object({
      kind: z.literal("session_file"),
      sessionID: z.string().min(1),
      messageID: z.string().min(1),
      url: z.string().min(1),
      mime: z.string().min(1),
      filename: z.string().min(1),
      bytes: z.number().int().nonnegative().optional(),
      sha: ArtifactSpaceSHA256.optional(),
    })
    .strict(),
])
export type ArtifactSpaceLocator = z.infer<typeof ArtifactSpaceLocator>

export const ArtifactSpaceItem = z
  .object({
    id: z.string().min(1),
    projectID: z.string().min(1),
    directory: z.string().min(1),
    projectName: z.string().min(1),
    ownerKind: ArtifactSpaceOwnerKind,
    ownerID: z.string().min(1),
    ownerTitle: z.string(),
    sessionID: z.string().min(1).nullable(),
    taskID: z.string().min(1).nullable(),
    messageID: z.string().min(1).nullable(),
    sourceKind: ArtifactSpaceSourceKind,
    category: ArtifactSpaceCategory,
    rendererOrMime: z.string().min(1),
    title: z.string().min(1),
    subtitle: z.string().nullable(),
    subtitleMetrics: ArtifactSpaceSubtitleMetric.array().optional(),
    byteSize: z.number().int().nonnegative().nullable(),
    coverUrl: z.string().min(1).nullable(),
    sourceDownload: ArtifactSpaceDownloadTarget.nullable(),
    locator: ArtifactSpaceLocator,
    pinned: z.boolean(),
    pinnedAt: z.number().int().nonnegative().nullable(),
    archived: z.number().int().nonnegative().nullable(),
    isForkCopy: z.boolean(),
    timeCreated: z.number().int().nonnegative(),
    timeUpdated: z.number().int().nonnegative(),
  })
  .strict()
export type ArtifactSpaceItem = z.infer<typeof ArtifactSpaceItem>

export const ArtifactSpaceCursor = z
  .object({
    pinned: z.boolean(),
    time: z.number().int().nonnegative(),
    name: z.string().optional(),
    id: z.string().min(1),
  })
  .strict()
export type ArtifactSpaceCursor = z.infer<typeof ArtifactSpaceCursor>

export const ArtifactSpaceProjectFacet = z
  .object({
    projectID: z.string().min(1),
    directory: z.string().min(1),
    name: z.string().min(1),
    count: z.number().int().nonnegative(),
  })
  .strict()
export type ArtifactSpaceProjectFacet = z.infer<typeof ArtifactSpaceProjectFacet>

export const ArtifactSpaceCategoryCounts = z
  .object({
    document: z.number().int().nonnegative(),
    presentation: z.number().int().nonnegative(),
    spreadsheet: z.number().int().nonnegative(),
    chart_dashboard: z.number().int().nonnegative(),
    code_diff: z.number().int().nonnegative(),
    interactive_app: z.number().int().nonnegative(),
    media: z.number().int().nonnegative(),
    file: z.number().int().nonnegative(),
    screenshot: z.number().int().nonnegative(),
  })
  .strict()
export type ArtifactSpaceCategoryCounts = z.infer<typeof ArtifactSpaceCategoryCounts>

export const ArtifactSpaceFacets = z
  .object({
    total: z.number().int().nonnegative(),
    pinned: z.number().int().nonnegative(),
    screenshots: z.number().int().nonnegative(),
    byCategory: ArtifactSpaceCategoryCounts,
    projects: ArtifactSpaceProjectFacet.array(),
  })
  .strict()
export type ArtifactSpaceFacets = z.infer<typeof ArtifactSpaceFacets>

export const ArtifactSpacePage = z
  .object({
    items: ArtifactSpaceItem.array(),
    nextCursor: ArtifactSpaceCursor.nullable(),
    facets: ArtifactSpaceFacets,
  })
  .strict()
export type ArtifactSpacePage = z.infer<typeof ArtifactSpacePage>

export const ArtifactSpacePinInput = z
  .object({
    pinned: z.boolean(),
  })
  .strict()
export type ArtifactSpacePinInput = z.infer<typeof ArtifactSpacePinInput>

export const ArtifactSpacePinResult = z
  .object({
    entryID: z.string().min(1),
    pinned: z.boolean(),
    pinnedAt: z.number().int().nonnegative().nullable(),
  })
  .strict()
export type ArtifactSpacePinResult = z.infer<typeof ArtifactSpacePinResult>

export const ArtifactSpaceChangedEvent = z
  .object({
    type: z.literal("space.artifact-changed"),
    sourceType: z.string().min(1),
    projectID: z.string().min(1),
    directory: z.string().min(1),
    entryID: z.string().min(1).optional(),
    artifactID: z.string().min(1).optional(),
    sessionID: z.string().min(1).optional(),
    taskID: z.string().min(1).optional(),
    action: z.enum(["upserted", "removed", "pinned"]),
    sequence: z.number(),
  })
  .strict()
export type ArtifactSpaceChangedEvent = z.infer<typeof ArtifactSpaceChangedEvent>

export type ArtifactSpaceRemovalHint = Partial<Pick<ArtifactSpaceChangedEvent,
  "projectID" | "directory" | "sourceType" | "entryID" | "artifactID" | "sessionID" | "taskID"
>>

/** A change-feed gap can omit the entry ID. Only a project deletion removes the whole project. */
export function artifactSpaceRemovalScope(hint: ArtifactSpaceRemovalHint) {
  if (hint.entryID) return "entry"
  if (hint.artifactID) return "artifact"
  if (hint.sessionID || hint.taskID) return "owner"
  if (hint.projectID && hint.sourceType === "project.deleted") return "project"
  return "invalidate"
}

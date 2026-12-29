import z from "zod"
import { Identifier } from "../id/id"
import { SessionTable, SESSION_KINDS } from "./session.sql"
import { CapabilityRules } from "@/capability/rules"
import { SideChatIdentity, sideChatIdentity } from "@/chat/side-chat-identity"

type SessionRow = typeof SessionTable.$inferSelect

export const CREATE_INTENT_KEY = "__opencorvusCreateIntent"

function internalMetadataKey(key: string) {
  return key === "inboxHandoff" || key === "dynamicMember" || key.startsWith("__opencorvus")
}

function visibleSessionMetadata(metadata: Info["metadata"]) {
  if (!metadata || !Object.keys(metadata).some(internalMetadataKey)) return metadata
  const visible = Object.entries(metadata).filter(([key]) => !internalMetadataKey(key))
  return visible.length ? Object.fromEntries(visible) : undefined
}

/** Metadata patches merge this projection into the stored row. Validate an
 * identity supplied by a writer without rewriting its history or boundary. */
export function publicSessionMetadata(metadata: Info["metadata"]) {
  sideChatIdentity(metadata)
  return visibleSessionMetadata(metadata)
}

export function fromRow(row: SessionRow): Info {
  const summary =
    row.summary_additions !== null || row.summary_deletions !== null || row.summary_files !== null
      ? {
          additions: row.summary_additions ?? 0,
          deletions: row.summary_deletions ?? 0,
          files: row.summary_files ?? 0,
        }
      : undefined
  const share = row.share_url ? { url: row.share_url } : undefined
  return {
    id: row.id,
    slug: row.slug,
    projectID: row.project_id,
    directory: row.directory,
    parentID: row.parent_id ?? undefined,
    title: row.title,
    version: row.version,
    kind: row.kind,
    metadata: visibleSessionMetadata(row.metadata ?? undefined),
    summary,
    share,
    permission: row.permission ?? undefined,
    time: {
      created: row.time_created,
      updated: row.time_updated,
      archived: row.time_archived ?? undefined,
      pinned: row.time_pinned ?? undefined,
    },
  }
}

export function toRow(info: Info) {
  return {
    id: info.id,
    project_id: info.projectID,
    parent_id: info.parentID,
    slug: info.slug,
    directory: info.directory,
    title: info.title,
    version: info.version,
    kind: info.kind,
    metadata: visibleSessionMetadata(info.metadata) ?? null,
    share_url: info.share?.url,
    summary_additions: info.summary?.additions,
    summary_deletions: info.summary?.deletions,
    summary_files: info.summary?.files,
    permission: info.permission,
    time_created: info.time.created,
    time_updated: info.time.updated,
    time_archived: info.time.archived,
    time_pinned: info.time.pinned,
  }
}

export const Info = z
  .object({
    id: Identifier.schema("session"),
    slug: z.string(),
    projectID: z.string(),
    directory: z.string(),
    parentID: Identifier.schema("session").optional(),
    summary: z
      .object({
        additions: z.number(),
        deletions: z.number(),
        files: z.number(),
      })
      .optional(),
    share: z
      .object({
        url: z.string(),
      })
      .optional()
      .describe("Historical session-share link metadata retained for storage compatibility. Session sharing is not implemented in this runtime and no route creates or publishes shares."),
    title: z.string(),
    version: z.string(),
    /** Session's role/purpose, fixed at creation. Authoritative source of
     *  "what is this session for"; UI channel routing reads this column
     *  directly. See SessionKind in session.sql.ts. */
    kind: z.enum(SESSION_KINDS),
    /** Free-form per-session state. */
    metadata: z.looseObject({ delegation: z.record(z.string(), z.unknown()).optional() }).optional(),
    time: z.object({
      created: z.number(),
      updated: z.number(),
      archived: z.number().optional(),
      pinned: z.number().optional(),
    }),
    permission: CapabilityRules.Ruleset.optional(),
  })
  .meta({
    ref: "Session",
  })
export type Info = z.output<typeof Info>

export function validateKindParent(input: Pick<Info, "kind" | "parentID">, ctx: z.RefinementCtx) {
  if (input.kind === "root" && input.parentID !== undefined) {
    ctx.addIssue({ code: "custom", path: ["parentID"], message: 'Child session cannot have kind="root"' })
  }
}

export const CreateMetadata = Info.shape.metadata.superRefine((metadata, ctx) => {
  for (const key of Object.keys(metadata ?? {})) {
    if (key === "sideChat" || key === "fork" || internalMetadataKey(key)) {
      ctx.addIssue({ code: "custom", path: [key], message: "Session metadata field is reserved for the server" })
    }
  }
})

export function validateSessionWrite(input: Pick<Info, "kind" | "parentID" | "metadata">, ctx: z.RefinementCtx) {
  validateKindParent(input, ctx)
  if (input.metadata?.sideChat === undefined) return
  const identity = SideChatIdentity.safeParse(input.metadata.sideChat)
  if (!identity.success) {
    for (const issue of identity.error.issues) {
      ctx.addIssue({ code: "custom", path: ["metadata", "sideChat", ...issue.path], message: issue.message })
    }
  }
}

export const SessionWrite = Info.pick({ kind: true, parentID: true, metadata: true }).superRefine(validateSessionWrite)

export const ProjectInfo = z
  .object({
    id: z.string(),
    name: z.string().optional(),
    worktree: z.string(),
  })
  .meta({
    ref: "ProjectSummary",
  })
export type ProjectInfo = z.output<typeof ProjectInfo>

export const GlobalInfo = Info.extend({
  project: ProjectInfo.nullable(),
}).meta({
  ref: "GlobalSession",
})
export type GlobalInfo = z.output<typeof GlobalInfo>

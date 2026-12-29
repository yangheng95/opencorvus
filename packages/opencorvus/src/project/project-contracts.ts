import z from "zod"
import { ProjectTable } from "./project.sql"
import { Log } from "../util/log"
import { BusEvent } from "@/bus/bus-event"
import { NamedError } from "@opencorvus-ai/util/error"
import { wellFormedUnicodeString } from "@/util/unicode-schema"

export const log = Log.create({ service: "project" })
export type Row = typeof ProjectTable.$inferSelect

export const DirectoryIntegrityError = NamedError.create(
  "ProjectDirectoryIntegrityError",
  z.object({
    directory: z.string(),
    reason: z.enum(["missing", "not-directory", "reserved-internal"]),
    message: z.string(),
  }),
)

export const DirectoryOccurrenceChangedError = NamedError.create(
  "ProjectDirectoryOccurrenceChangedError",
  z.object({
    directory: z.string(),
    message: z.string(),
  }),
)

export const GitDiscoveryError = NamedError.create(
  "ProjectGitDiscoveryError",
  z.object({
    directory: z.string(),
    reason: z.enum(["command-unavailable", "command-failed", "invalid-output"]),
    message: z.string(),
  }),
)

export const RegisteredDirectoryConflictError = NamedError.create(
  "ProjectRegisteredDirectoryConflictError",
  z.object({
    directory: z.string(),
    projectIDs: z.array(z.string()).min(2),
    message: z.string(),
  }),
)

export const DuplicateWorktreeIdentityError = NamedError.create(
  "ProjectDuplicateWorktreeIdentityError",
  z.object({
    worktree: z.string(),
    projectIDs: z.array(z.string()).min(2),
    message: z.string(),
  }),
)

export const ExecutionDirectoryProjectConflictError = NamedError.create(
  "ProjectExecutionDirectoryConflictError",
  z.object({
    directory: z.string(),
    projectID: z.string(),
    expectedProjectID: z.string(),
    message: z.string(),
  }),
)

export const ExecutionDirectoryNotGitError = NamedError.create(
  "ProjectExecutionDirectoryNotGitError",
  z.object({
    directory: z.string(),
    message: z.string(),
  }),
)

export const Icon = z
  .object({
    url: wellFormedUnicodeString().optional(),
    color: wellFormedUnicodeString().optional(),
  })
  .strict()

export const Commands = z
  .object({
    start: wellFormedUnicodeString().optional().describe("Startup script to run when creating a new workspace (worktree)"),
  })
  .strict()

export const Info = z
  .object({
    id: z.string(),
    worktree: z.string(),
    name: z.string().optional(),
    icon: Icon.optional(),
    commands: Commands.optional(),
    time: z.object({
      created: z.number(),
      updated: z.number(),
      pinned: z.number().optional(),
      initialized: z.number().optional(),
    }),
    sandboxes: z.array(z.string()),
  })
  .meta({
    ref: "Project",
  })
export type Info = z.infer<typeof Info>
export const InitGitResult = z
  .object({
    created: z.boolean(),
    project: Info,
  })
  .meta({
    ref: "ProjectInitGitResult",
  })
export const DiscoveredProject = z
  .object({
    id: z.string().optional(),
    directory: z.string(),
    name: z.string(),
    marker: z.string(),
  })
  .meta({
    ref: "DiscoveredProject",
  })
export type DiscoveredProject = z.infer<typeof DiscoveredProject>
export const Discovery = z
  .object({
    root: z.string(),
    defaultDirectory: z.string(),
    projects: DiscoveredProject.array(),
  })
  .meta({
    ref: "ProjectDiscovery",
  })
export type Discovery = z.infer<typeof Discovery>

const DeletedInfo = z.object({
  id: z.string(),
  worktree: z.string(),
  time: z.object({
    deleted: z.number(),
  }),
})
type DeletedInfo = z.infer<typeof DeletedInfo>

export const Event = {
  Updated: BusEvent.define("project.updated", Info),
  Deleted: BusEvent.define("project.deleted", DeletedInfo),
}

export function fromRow(row: Row): Info {
  const icon =
    row.icon_url || row.icon_color
      ? { url: row.icon_url ?? undefined, color: row.icon_color ?? undefined }
      : undefined
  return {
    id: row.id,
    worktree: row.worktree,
    name: row.name ?? undefined,
    icon,
    time: {
      created: row.time_created,
      updated: row.time_updated,
      pinned: row.time_pinned ?? undefined,
      initialized: row.time_initialized ?? undefined,
    },
    sandboxes: row.sandboxes,
    commands: row.commands ?? undefined,
  }
}

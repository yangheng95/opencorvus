import { BusEvent } from "@/bus/bus-event"
import z from "zod"
import { NamedError } from "@opencorvus-ai/util/error"
import { Identifier } from "@/id/id"

export const SEMANTIC_VERSION = 1 as const
const DOCUMENT_VERSION = 1 as const
export const DEFAULT_DOCUMENT_TOKEN_LIMIT = 10_000
export const RECENT_COVERAGE_LIMIT = 500
export const ORGANIZER_LEASE_TTL_MS = 15 * 60_000
export const ORGANIZER_RETRY_BACKOFF_MS = 5 * 60_000

export const OrganizationRequested = BusEvent.define(
  "project.memory.organize.requested",
  z.object({ projectID: z.string().min(1) }),
)

export const NoticeChanged = BusEvent.define(
  "project.memory.notice.changed",
  z.object({
    projectID: z.string().min(1),
    status: z.enum([
      "idle",
      "organizing",
      "capacity_reached",
      "evidence_too_large",
      "model_context_incompatible",
      "unavailable",
      "retry_wait",
    ]),
    message: z.string().min(1),
    generation: z.string().min(1),
    acknowledged: z.boolean(),
  }),
)

const OrganizerStatus = z.enum([
  "idle",
  "organizing",
  "capacity_reached",
  "evidence_too_large",
  "model_context_incompatible",
  "unavailable",
  "retry_wait",
])
export type OrganizerStatus = z.infer<typeof OrganizerStatus>

const ConsolidatedRolloutRef = z.object({
  sessionID: z.string().min(1),
  slug: z.string(),
  title: z.string(),
  sourceUpdatedAt: z.number().int().nonnegative(),
  digest: z.string().min(1),
})
export type ConsolidatedRolloutRef = z.infer<typeof ConsolidatedRolloutRef>

export const DocumentEnvelope = z.object({
  version: z.literal(DOCUMENT_VERSION),
  revision: z.number().int().nonnegative(),
  markdown: z.string(),
  tokenCount: z.number().int().nonnegative(),
  status: OrganizerStatus,
  recentCoveredOccurrenceIDs: z.array(z.string()).max(RECENT_COVERAGE_LIMIT),
  consolidatedRollouts: z.array(ConsolidatedRolloutRef).default([]),
  droppedPendingCount: z.number().int().nonnegative(),
  availabilityGeneration: z.number().int().nonnegative(),
  unavailableGeneration: z.string().min(1).optional(),
  organizerLease: z
    .object({
      id: z.string().min(1),
      availabilityGeneration: z.number().int().nonnegative(),
      revision: z.number().int().nonnegative(),
      expiresAt: z.number().int().nonnegative(),
      ownerOccurrenceID: z.string().min(1).optional(),
    })
    .optional(),
  retryBackoff: z
    .object({
      inputDigest: z.string().min(1),
      retryAfter: z.number().int().nonnegative(),
    })
    .optional(),
  notice: z
    .object({
      status: OrganizerStatus,
      message: z.string().min(1),
      generation: z.string().min(1),
      acknowledged: z.boolean(),
    })
    .optional(),
  timeCreated: z.number().int().nonnegative(),
  timeUpdated: z.number().int().nonnegative(),
})
export type DocumentEnvelope = z.infer<typeof DocumentEnvelope>

export const ProtectedProjectMemoryError = NamedError.create(
  "ProtectedProjectMemoryError",
  z.object({
    message: z.string(),
    code: z.literal("protected_project_memory"),
    fileID: z.string(),
  }),
)

export function documentFileID(projectID: string) {
  return Identifier.deterministic("memory", `project-context\0${projectID}`)
}

export function documentChunkID(projectID: string) {
  return Identifier.deterministic("memchunk", `project-context\0${projectID}`)
}

export function currentOrganizerLease(
  envelope: DocumentEnvelope,
  input: { leaseID: string; expectedRevision: number },
) {
  const lease = envelope.organizerLease
  return lease &&
    lease.id === input.leaseID &&
    lease.availabilityGeneration === envelope.availabilityGeneration &&
    lease.revision === input.expectedRevision
    ? lease
    : undefined
}

export function ownsOrganizerLease(
  envelope: DocumentEnvelope,
  input: { leaseID: string; expectedRevision: number; time: number },
) {
  const lease = currentOrganizerLease(envelope, input)
  return Boolean(lease && lease.expiresAt > input.time)
}

export function initialEnvelope(now = Date.now()): DocumentEnvelope {
  return DocumentEnvelope.parse({
    version: DOCUMENT_VERSION,
    revision: 0,
    markdown: "",
    tokenCount: 0,
    status: "idle",
    recentCoveredOccurrenceIDs: [],
    consolidatedRollouts: [],
    droppedPendingCount: 0,
    availabilityGeneration: 0,
    timeCreated: now,
    timeUpdated: now,
  })
}

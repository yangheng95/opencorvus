import { Database, NotFoundError, and, asc, eq, gt, sql } from "@/storage/db"
import { currentControlLeaseInTransaction } from "@/engine/control-lease"
import { Instance } from "@/project/instance"
import { ChannelId } from "../catalog"
import { ChannelIngressAcceptedTable, ChannelIngressOutcomeTable } from "../channel.sql"
import { BusPublicationOutboxTable } from "@/bus/bus.sql"
import { ProjectTable } from "@/project/project.sql"
import z from "zod"
import { type Accepted, CHANNEL_CAUSATION_SOURCE, ChannelIngressInspectionQuery } from "./schema"

export function inspect(
  input: { platform: z.output<typeof ChannelId>; requestID: string } & z.input<typeof ChannelIngressInspectionQuery>,
) {
  const { platform, requestID: rawRequestID, ...queryInput } = input
  const requestID = rawRequestID.trim()
  const query = ChannelIngressInspectionQuery.parse(queryInput)
  const currentProjectID = Instance.project.id
  if (query.projectID !== undefined && query.projectID !== currentProjectID) {
    throw new NotFoundError({ message: `Channel ingress request not found: ${requestID}` })
  }
  const accepted = Database.use((db) =>
    db
      .select()
      .from(ChannelIngressAcceptedTable)
      .where(
        and(
          eq(ChannelIngressAcceptedTable.project_id, currentProjectID),
          eq(ChannelIngressAcceptedTable.platform, platform),
          eq(ChannelIngressAcceptedTable.request_id, requestID),
        ),
      )
      .get(),
  )
  if (!accepted) throw new NotFoundError({ message: `Channel ingress request not found: ${requestID}` })
  return inspectAccepted(accepted, query)
}

export class ChannelIngressOutcomeUnknownError extends Error {
  constructor(
    readonly requestID: string,
    readonly diagnostic?: ReturnType<typeof inspectAccepted>,
  ) {
    super(
      `Channel ingress request ${requestID} has an unknown outcome; original effect evidence is available for review`,
    )
    this.name = "ChannelIngressOutcomeUnknownError"
  }
  toObject() {
    return {
      name: this.name,
      data: {
        code: "CHANNEL_INGRESS_OUTCOME_UNKNOWN",
        requestID: this.requestID,
        message: this.message,
        diagnostic: this.diagnostic,
      },
    }
  }
}

export class ChannelIngressProcessingError extends Error {
  override readonly name = "ChannelIngressProcessingError"
  constructor(readonly diagnostic: ReturnType<typeof inspectAccepted>) {
    super(`Channel ingress request ${diagnostic.requestID} is owned by an active process`)
  }
  toObject() {
    return {
      name: this.name,
      data: { code: "CHANNEL_INGRESS_PROCESSING", message: this.message, diagnostic: this.diagnostic },
    }
  }
}

export class ChannelIngressOwnerConflictError extends Error {
  override readonly name = "ChannelIngressOwnerConflictError"
  constructor(readonly diagnostic: ReturnType<typeof inspectAccepted>) {
    super(`Channel ingress request ${diagnostic.requestID} belongs to an unavailable original Project occurrence`)
  }
  toObject() {
    return {
      name: this.name,
      data: { code: "CHANNEL_INGRESS_OWNER_CONFLICT", message: this.message, diagnostic: this.diagnostic },
    }
  }
}

export function inspectAccepted(accepted: Accepted, query = ChannelIngressInspectionQuery.parse({})) {
  const current = Database.use((db) =>
    db
      .select({ generation: ProjectTable.generation })
      .from(ProjectTable)
      .where(eq(ProjectTable.id, accepted.project_id))
      .get(),
  )
  const raw = Database.use((db) => {
    const column =
      query.field === "outcome"
        ? ChannelIngressOutcomeTable.result
        : query.field === "effect"
          ? ChannelIngressAcceptedTable.effect
          : ChannelIngressAcceptedTable.input
    const fields = {
      total: sql<number>`coalesce(length(cast(${column} AS BLOB)),0)`,
      chunk: sql<Uint8Array | null>`substr(cast(${column} AS BLOB),${query.byteOffset + 1},4096)`,
    }
    return query.field === "outcome"
      ? db
          .select(fields)
          .from(ChannelIngressOutcomeTable)
          .where(eq(ChannelIngressOutcomeTable.request_id, accepted.id))
          .get()
      : db.select(fields).from(ChannelIngressAcceptedTable).where(eq(ChannelIngressAcceptedTable.id, accepted.id)).get()
  })
  const bytes = Buffer.from(raw?.chunk ?? [])
  const sources = Database.use((db) =>
    db
      .select({ occurrenceID: BusPublicationOutboxTable.occurrence_id, type: BusPublicationOutboxTable.event_type })
      .from(BusPublicationOutboxTable)
      .where(
        and(
          eq(BusPublicationOutboxTable.project_id, accepted.project_id),
          sql`json_extract(${BusPublicationOutboxTable.causation}, '$.source') = ${CHANNEL_CAUSATION_SOURCE}`,
          sql`json_extract(${BusPublicationOutboxTable.causation}, '$.occurrenceID') = ${accepted.id}`,
          query.afterSource ? gt(BusPublicationOutboxTable.occurrence_id, query.afterSource) : undefined,
        ),
      )
      .orderBy(asc(BusPublicationOutboxTable.occurrence_id))
      .limit(query.limit + 1)
      .all(),
  )
  return {
    acceptedID: accepted.id,
    requestID: accepted.request_id,
    platform: accepted.platform,
    projectID: accepted.project_id,
    projectGeneration: accepted.project_generation,
    currentProjectGeneration: current?.generation ?? null,
    owner:
      accepted.project_generation === null
        ? ("unknown" as const)
        : current?.generation === accepted.project_generation
          ? ("current" as const)
          : ("retired" as const),
    effect: accepted.effect?.kind ?? null,
    acceptedAt: accepted.time_created,
    outcomeRecorded: Database.use((db) =>
      Boolean(
        db
          .select({ id: ChannelIngressOutcomeTable.request_id })
          .from(ChannelIngressOutcomeTable)
          .where(eq(ChannelIngressOutcomeTable.request_id, accepted.id))
          .get(),
      ),
    ),
    body: {
      field: query.field,
      encoding: "base64" as const,
      byteOffset: query.byteOffset,
      totalBytes: raw?.total ?? 0,
      data: bytes.toString("base64"),
      nextByteOffset: query.byteOffset + bytes.length < (raw?.total ?? 0) ? query.byteOffset + bytes.length : null,
    },
    sourceOccurrences: sources.slice(0, query.limit),
    nextSource: sources.length > query.limit ? sources[query.limit - 1]!.occurrenceID : null,
    lease: Database.use((db) => currentControlLeaseInTransaction(db, "effect", accepted.id)) ?? null,
  }
}

export function assertCurrentOwner(accepted: Accepted) {
  const current = Database.use((db) =>
    db
      .select({ generation: ProjectTable.generation })
      .from(ProjectTable)
      .where(eq(ProjectTable.id, accepted.project_id))
      .get(),
  )
  if (
    accepted.project_id !== Instance.project.id ||
    (accepted.project_generation !== null &&
      (current?.generation !== accepted.project_generation ||
        Instance.projectGeneration !== accepted.project_generation))
  )
    throw new ChannelIngressOwnerConflictError(inspectAccepted(accepted))
  if (accepted.project_generation === null)
    throw new ChannelIngressOutcomeUnknownError(accepted.request_id, inspectAccepted(accepted))
}

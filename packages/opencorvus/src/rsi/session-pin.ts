import z from "zod"
import { ProjectInstanceContext } from "@/project/instance-context"
import { SessionEventLog } from "@/session/event-log"
import { SessionEventTable, SessionTable } from "@/session/session.sql"
import { Database, and, desc, eq, sql } from "@/storage/db"
import { GenomeRepository } from "./genome-repo"
import { deployment } from "./operator-policy"
import { GenomeTreeCache, type SessionGenomePin } from "./tree-cache"
import { normalizeModelFamily, rsiScopeKey } from "./types"

export const SESSION_GENOME_PIN_CONTROL_KIND = "genome_pin" as const

const SessionGenomePinPayloadSchema = z
  .object({
    control_kind: z.literal(SESSION_GENOME_PIN_CONTROL_KIND),
    global_activation_id: z.string().nullable().optional(),
    project_activation_id: z.string().nullable().optional(),
    global_commit: z.string().min(1),
    project_commit: z.string().min(1),
    project_id: z.string().nullable(),
    model_family: z.string().min(1),
    factory_revision: z.string().min(1).optional(),
  })
  .passthrough()

function currentProjectID(): string | null {
  try {
    return ProjectInstanceContext.tryUse()?.project?.id ?? null
  } catch {
    return null
  }
}

function parsePinPayload(payload: unknown): SessionGenomePin | undefined {
  const parsed = SessionGenomePinPayloadSchema.safeParse(payload)
  if (!parsed.success) return undefined
  return {
    globalActivationID: parsed.data.global_activation_id,
    projectActivationID: parsed.data.project_activation_id,
    globalCommit: parsed.data.global_commit,
    projectCommit: parsed.data.project_commit,
    projectID: parsed.data.project_id,
    modelFamily: parsed.data.model_family,
    factoryRevision: parsed.data.factory_revision ?? GenomeTreeCache.factoryRevision(),
  }
}

function readPinInTransaction(db: Database.TxOrDb, sessionID: string): SessionGenomePin | undefined {
  const row = db
    .select({ payload: SessionEventTable.payload })
    .from(SessionEventTable)
    .where(
      and(
        eq(SessionEventTable.session_id, sessionID),
        eq(SessionEventTable.kind, "session_control"),
        sql`json_extract(${SessionEventTable.payload}, '$.control_kind') = ${SESSION_GENOME_PIN_CONTROL_KIND}`,
      ),
    )
    .orderBy(desc(SessionEventTable.seq))
    .limit(1)
    .get()
  return parsePinPayload(row?.payload)
}

export function readSessionGenomePin(sessionID?: string): SessionGenomePin | undefined {
  if (!sessionID) return undefined
  if (GenomeTreeCache.isFactoryMode()) {
    return {
      globalCommit: "factory",
      projectCommit: "factory",
      projectID: currentProjectID(),
      modelFamily: "general",
      factoryRevision: GenomeTreeCache.factoryRevision(),
    }
  }
  const payload = SessionEventLog.list(sessionID, {
    kinds: ["session_control"],
    controlKind: SESSION_GENOME_PIN_CONTROL_KIND,
    newestFirst: true,
    limit: 1,
  })[0]?.payload
  return parsePinPayload(payload)
}

export function ensureSessionGenomePin(input: {
  sessionID?: string
  projectID?: string | null
  providerID?: string | null
  modelID?: string | null
}): SessionGenomePin {
  const projectID = input.projectID !== undefined ? input.projectID : currentProjectID()
  const modelFamily = normalizeModelFamily(input.modelID, input.providerID)
  const factoryRevision = GenomeTreeCache.factoryRevision()
  if (GenomeTreeCache.isFactoryMode()) {
    return {
      globalCommit: "factory",
      projectCommit: "factory",
      projectID,
      modelFamily,
      factoryRevision,
    }
  }

  const existing = readSessionGenomePin(input.sessionID)
  if (existing) return existing

  if (!input.sessionID) {
    const global = GenomeRepository.getPointerSync("global")?.deployment
    const project = projectID ? GenomeRepository.getPointerSync("project", projectID)?.deployment : undefined
    return {
      globalActivationID: global?.activationID ?? null,
      projectActivationID: project?.activationID ?? null,
      globalCommit: global?.commitSha ?? "factory",
      projectCommit: project?.commitSha ?? "factory",
      projectID,
      modelFamily,
      factoryRevision,
    }
  }

  const sessionID = input.sessionID
  // Single atomic transaction: verify durable session existence, return any racing winner,
  // or snapshot live pointers and persist `genome_pin` atomically (never swallowing durable DB faults).
  return Database.immediateTransaction((db) => {
    const raceWinner = readPinInTransaction(db, sessionID)
    if (raceWinner) return raceWinner

    const durableSession = db
      .select({ id: SessionTable.id, projectID: SessionTable.project_id })
      .from(SessionTable)
      .where(eq(SessionTable.id, sessionID))
      .get()

    const resolvedProjectID = durableSession?.projectID ?? projectID
    const globalRow = deployment(db, "global")
    const projectRow = resolvedProjectID ? deployment(db, rsiScopeKey("project", resolvedProjectID)) : undefined
    const globalCommit = globalRow?.commitSha ?? "factory"
    const projectCommit = projectRow?.commitSha ?? "factory"
    const pin: SessionGenomePin = {
      globalActivationID: globalRow?.activationID ?? null,
      projectActivationID: projectRow?.activationID ?? null,
      globalCommit,
      projectCommit,
      projectID: resolvedProjectID,
      modelFamily,
      factoryRevision,
    }

    if (!durableSession) {
      return pin
    }

    SessionEventLog.appendInTransaction(db, {
      sessionID,
      kind: "session_control",
      refID: `genome-pin:${globalCommit.slice(0, 10)}:${projectCommit.slice(0, 10)}`,
      payload: {
        control_kind: SESSION_GENOME_PIN_CONTROL_KIND,
        global_activation_id: pin.globalActivationID,
        project_activation_id: pin.projectActivationID,
        global_commit: globalCommit,
        project_commit: projectCommit,
        project_id: resolvedProjectID,
        model_family: modelFamily,
        factory_revision: factoryRevision,
      },
    })
    return pin
  })
}

GenomeTreeCache.registerSessionPinProvider({
  readSessionPin: readSessionGenomePin,
  ensureSessionPin: ensureSessionGenomePin,
})

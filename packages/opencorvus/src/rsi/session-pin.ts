import z from "zod"
import { ProjectInstanceContext } from "@/project/instance-context"
import { SessionEventLog } from "@/session/event-log"
import { Database } from "@/storage/db"
import { GenomeRepository } from "./genome-repo"
import { GenomeTreeCache, type SessionGenomePin } from "./tree-cache"
import { normalizeModelFamily } from "./types"

export const SESSION_GENOME_PIN_CONTROL_KIND = "genome_pin" as const

const SessionGenomePinPayloadSchema = z
  .object({
    control_kind: z.literal(SESSION_GENOME_PIN_CONTROL_KIND),
    global_commit: z.string().min(1),
    project_commit: z.string().min(1),
    project_id: z.string().nullable(),
    model_family: z.string().min(1),
  })
  .passthrough()

function currentProjectID(): string | null {
  try {
    return ProjectInstanceContext.tryUse()?.project?.id ?? null
  } catch {
    return null
  }
}

export function readSessionGenomePin(sessionID?: string): SessionGenomePin | undefined {
  if (!sessionID) return undefined
  if (GenomeTreeCache.isFactoryMode()) {
    return {
      globalCommit: "factory",
      projectCommit: "factory",
      projectID: currentProjectID(),
      modelFamily: "general",
    }
  }
  const payload = SessionEventLog.list(sessionID, {
    kinds: ["session_control"],
    controlKind: SESSION_GENOME_PIN_CONTROL_KIND,
    newestFirst: true,
    limit: 1,
  })[0]?.payload
  const parsed = SessionGenomePinPayloadSchema.safeParse(payload)
  if (!parsed.success) return undefined
  return {
    globalCommit: parsed.data.global_commit,
    projectCommit: parsed.data.project_commit,
    projectID: parsed.data.project_id,
    modelFamily: parsed.data.model_family,
  }
}

export function ensureSessionGenomePin(input: {
  sessionID?: string
  projectID?: string | null
  providerID?: string | null
  modelID?: string | null
}): SessionGenomePin {
  const projectID = input.projectID !== undefined ? input.projectID : currentProjectID()
  const modelFamily = normalizeModelFamily(input.modelID, input.providerID)
  if (GenomeTreeCache.isFactoryMode()) {
    return {
      globalCommit: "factory",
      projectCommit: "factory",
      projectID,
      modelFamily,
    }
  }

  const existing = readSessionGenomePin(input.sessionID)
  if (existing) return existing

  const globalCommit = GenomeRepository.getPointerSync("global")?.activeCommit ?? "factory"
  const projectCommit =
    projectID ? (GenomeRepository.getPointerSync("project", projectID)?.activeCommit ?? "factory") : "factory"

  if (input.sessionID) {
    const sessionID = input.sessionID
    try {
      Database.immediateTransaction((db) => {
        const raceExisting = readSessionGenomePin(sessionID)
        if (raceExisting) return
        SessionEventLog.appendInTransaction(db, {
          sessionID,
          kind: "session_control",
          refID: `genome-pin:${globalCommit.slice(0, 10)}:${projectCommit.slice(0, 10)}`,
          payload: {
            control_kind: SESSION_GENOME_PIN_CONTROL_KIND,
            global_commit: globalCommit,
            project_commit: projectCommit,
            project_id: projectID,
            model_family: modelFamily,
          },
        })
      })
    } catch {
      // Ephemeral or unpersisted session IDs fall back cleanly to the live resolved pin.
    }
  }

  return {
    globalCommit,
    projectCommit,
    projectID,
    modelFamily,
  }
}

GenomeTreeCache.registerSessionPinProvider({
  readSessionPin: readSessionGenomePin,
  ensureSessionPin: ensureSessionGenomePin,
})

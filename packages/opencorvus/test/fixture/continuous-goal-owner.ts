import { randomUUID } from "node:crypto"
import { resolveGoalOwner, type GoalOwner } from "@/continuous-goal/store"
import { EngineTaskTable } from "@/engine/engine.sql"
import { Identifier } from "@/id/id"
import { ensureMissionSession } from "@/mission/session"
import { Instance } from "@/project/instance"
import { ProtocolStore } from "@/protocol/store"
import { Session } from "@/session"
import { Database } from "@/storage/db"

/** Establish just the owner binding, before its first goal or task input. */
export async function taskOwner(mission?: Pick<GoalOwner, "id" | "missionID">, model?: string) {
  const root = await Session.create({
    kind: "root", title: "Goal contract Task",
    metadata: model ? { configOverlay: { model } } : undefined,
  })
  const id = Identifier.ascending("task")
  Database.immediateTransaction(db => {
    db.insert(EngineTaskTable).values({
      id,
      project_id: Instance.project.id,
      session_id: root.id,
      source: mission ? "mission" : "test",
      product_pillar: "code",
      title: root.title,
      request: "Deliver result",
      time_created: Date.now(),
      ...(mission
        ? { metadata: { actor: "mission", mission: { id: mission.missionID, session_id: mission.id } } }
        : {}),
    }).run()
  })
  return { owner: resolveGoalOwner({ kind: "task", id }), root }
}

export async function missionOwner(model?: string) {
  const missionID = randomUUID()
  const session = await ensureMissionSession({
    missionID,
    defaultCwd: Instance.directory,
    productPillar: "work",
    heldExpertSquadIDs: ["base"],
    initialConfigOverlay: model ? { model } : undefined,
  })
  Database.immediateTransaction(() =>
    ProtocolStore.appendEventInTransaction({
      kind: "event",
      type: "mission.execution.opened",
      aggregate: "session",
      aggregate_id: session.id,
      source: "mission.wake",
      correlation_id: randomUUID(),
      payload: { missionID, requestID: "goal-test-open", requestFingerprint: "a".repeat(64) },
    }),
  )
  return { owner: resolveGoalOwner({ kind: "mission", id: session.id }), session, missionID }
}

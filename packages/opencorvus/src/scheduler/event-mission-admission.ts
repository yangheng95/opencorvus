import { Database, and, eq } from "@/storage/db"
import { Session } from "@/session"
import { SessionTable } from "@/session/session.sql"
import { requireMissionSession } from "@/mission/session"
import { admitMissionExecutionWake, type MissionExecutionWakeAdmission } from "@/mission/execution-closure"
import {
  assertMissionSchedulerOccurrenceAdmission,
  missionSchedulerOccurrenceDisposition,
  type MissionSchedulerOccurrenceDisposition,
} from "@/protocol/delivery"
import { type EventJobFire } from "./event-contracts"

export async function admitEventSessionWake<Receipt extends { activation: Promise<unknown> }>(
  session: Session.Info,
  fire: EventJobFire,
  wake: (admission?: MissionExecutionWakeAdmission) => Receipt | Promise<Receipt>,
): Promise<Receipt> {
  if (session.kind !== "mission") {
    const receipt = await wake()
    await receipt.activation
    return receipt
  }
  const mission = await requireMissionSession(session.id)
  // Mission admission owns the same activation wait under its opening fence.
  return admitMissionExecutionWake({
    missionID: mission.missionID,
    sessionID: mission.id,
    wake: (admission) => {
      if (!fire.mission_opened_event_id) {
        throw new Error(`Event fire ${fire.id} has no exact Mission opened occurrence binding`)
      }
      assertMissionSchedulerOccurrenceAdmission({
        sessionID: session.id,
        openedEventID: fire.mission_opened_event_id,
        admissionOpenedEventID: admission.closureEventID,
      })
      return wake(admission)
    },
  })
}

export function missionDispositionForEventFire(
  fire: Pick<
    EventJobFire,
    "target_session_id" | "mission_opened_event_id" | "mission_disposition" | "mission_closure_event_id"
  >,
): MissionSchedulerOccurrenceDisposition | undefined {
  const session = Database.use((db) =>
    db
      .select({ id: SessionTable.id })
      .from(SessionTable)
      .where(and(eq(SessionTable.id, fire.target_session_id), eq(SessionTable.kind, "mission")))
      .get(),
  )
  if (!session) return undefined
  if (fire.mission_disposition === "mission_closed" && fire.mission_closure_event_id) {
    return {
      kind: "mission_closed",
      openedEventID: null,
      closureEventID: fire.mission_closure_event_id,
    }
  }
  return missionSchedulerOccurrenceDisposition({
    sessionID: session.id,
    openedEventID: fire.mission_opened_event_id,
  })
}

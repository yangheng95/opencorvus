import { admitEventSessionWake } from "./event-mission-admission"
import { schedulerWakeContext } from "./session-wake-context"
import { Instance } from "@/project/instance"
import { createRightSidebarConversationSession } from "@/chat/session"
import { Database, eq } from "@/storage/db"
import { Session } from "@/session"
import { SessionTable } from "@/session/session.sql"
import type { SessionWake } from "@/session/wake"
import { Project } from "@/project/project"
import { runWithInitializedIndependentProject } from "@/project/independent-project-execution"
import { type MissionExecutionWakeAdmission } from "@/mission/execution-closure"
import { Filesystem } from "@/util/filesystem"
import { type EventJob, type EventJobFire } from "./event-contracts"
import { assertEventWakeOwnerInTransaction, assertEventProjectOwner, deterministicEventWakeID, findWakeMessageID } from "./event-claims"
export type EventSessionWakePort = Pick<typeof SessionWake, "resumePersistedWakeWithReceipt" | "wakeWithReceipt">
export type BeforeSessionWakeHook = (input: {
  fire: EventJobFire
  ownerID: string
  signal: AbortSignal
}) => void | Promise<void>

export function createEventWakeExecution(
  requireSessionWake: () => EventSessionWakePort, beforeWake: () => BeforeSessionWakeHook | undefined,
) {
  function resumeAdmittedEventWake(
    input: {
      ownerID: string
      session: Session.Info
      messageID: string
      fire: EventJobFire
      signal: AbortSignal
    },
    missionAdmission?: MissionExecutionWakeAdmission,
  ) {
    return requireSessionWake().resumePersistedWakeWithReceipt({
      sessionID: input.session.id,
      messageID: input.messageID,
      directory: input.session.directory,
      signal: input.signal,
      ownerPreflight: (db) => {
        assertEventWakeOwnerInTransaction(db, { fireID: input.fire.id, ownerID: input.ownerID, sessionID: input.session.id })
        missionAdmission?.ownerPreflight?.(db)
      },
      ownerLifecycle: missionAdmission?.ownerLifecycle,
    })
  }

  async function resumeEventWake(input: {
    ownerID: string
    session: Session.Info
    messageID: string
    fire: EventJobFire
    signal: AbortSignal
  }) {
    return admitEventSessionWake(input.session, input.fire, (missionAdmission) =>
      resumeAdmittedEventWake(input, missionAdmission),
    )
  }

  async function executeWake(input: {
    fire: EventJobFire
    job: EventJob
    ownerID: string
    signal: AbortSignal
  }): Promise<{ sessionID: string; messageID: string }> {
    throwIfAborted(input.signal)
    Database.use((db) => assertEventProjectOwner(db, input.fire))
    const target = Database.use((db) =>
      db
        .select({ directory: SessionTable.directory })
        .from(SessionTable)
        .where(eq(SessionTable.id, input.fire.target_session_id))
        .get(),
    )
    if (target)
      await Session.assertLineageInProject({
        sessionID: input.fire.target_session_id,
        projectID: input.fire.project_id,
      })
    // Event definitions name a Project or an existing Session. Their source
    // publication's ambient working directory is not another target identity.
    const directory = target?.directory ?? Project.get(input.fire.project_id)!.worktree
    if (Filesystem.resolve(Instance.directory) !== Filesystem.resolve(directory)) {
      return runWithInitializedIndependentProject({ directory, signal: input.signal, fn: () => executeWake(input) })
    }
    if (input.fire.creates_session) {
      const existing = Database.use((db) =>
        db
          .select({ id: SessionTable.id })
          .from(SessionTable)
          .where(eq(SessionTable.id, input.fire.target_session_id))
          .get(),
      )
      if (!existing) {
        await createRightSidebarConversationSession("work", {
          id: input.fire.target_session_id,
          title: input.job.name,
          commitInTransaction: (db, session) =>
            assertEventWakeOwnerInTransaction(db, {
              fireID: input.fire.id,
              ownerID: input.ownerID,
              sessionID: session.id,
            }),
        })
      }
    }
    throwIfAborted(input.signal)
    const messageID = deterministicEventWakeID("msg", input.fire.id)
    const textPartID = deterministicEventWakeID("prt", input.fire.id)
    await beforeWake()?.({ fire: input.fire, ownerID: input.ownerID, signal: input.signal })
    throwIfAborted(input.signal)
    const session = await Session.get(input.fire.target_session_id)
    const receipt = await admitEventSessionWake(session, input.fire, (missionAdmission) => {
      return requireSessionWake().wakeWithReceipt({
        sessionID: input.fire.target_session_id,
        messageID,
        textPartID,
        signal: input.signal,
        prompt: input.job.prompt,
        author: "orchestrator",
        agent: input.job.agent === "default" ? undefined : input.job.agent,
        reason: {
          source: "scheduler.event",
          jobID: input.job.id,
          jobName: input.job.name,
          fireID: input.fire.id,
          eventType: input.fire.event_type,
          oneShot: input.job.one_shot,
        },
        commitBundle: (message, parts) => {
          if (message.id !== messageID || !parts.some((part) => part.id === textPartID)) {
            throw new Error(`Event fire ${input.fire.id} wake materialized identities outside its durable authority`)
          }
          Database.use(db => assertEventWakeOwnerInTransaction(db, {
            fireID: input.fire.id,
            ownerID: input.ownerID,
            sessionID: message.sessionID,
          }))
        },
        ...schedulerWakeContext({ kind: "event" }, missionAdmission),
        ownerPreflight: (db) => {
          assertEventWakeOwnerInTransaction(db, { fireID: input.fire.id, ownerID: input.ownerID, sessionID: session.id })
          missionAdmission?.ownerPreflight?.(db)
        },
      }).catch(async (error) => {
        // Only a lost persistence response can be reconciled in this attempt.
        // Activation failures must return to the durable retry owner.
        throwIfAborted(input.signal)
        if (findWakeMessageID(input.fire) !== messageID) throw error
        const resumed = await resumeAdmittedEventWake(
          { session, messageID, fire: input.fire, ownerID: input.ownerID, signal: input.signal },
          missionAdmission,
        )
        return { sessionID: session.id, messageID, ...resumed }
      })
    })
    const sessionID = receipt.sessionID
    const persistedMessageID = findWakeMessageID(input.fire)
    if (persistedMessageID !== messageID) {
      throw new Error(`Event fire ${input.fire.id} wake returned outside its deterministic Message identity`)
    }
    return { sessionID, messageID: persistedMessageID }
  }

  function throwIfAborted(signal: AbortSignal): void {
    if (!signal.aborted) return
    throw signal.reason instanceof Error ? signal.reason : new Error("Event fire execution aborted")
  }

  return { resumeEventWake, executeWake, throwIfAborted }
}

import { clearRewindCursorForSession } from "@/engine/rewind"
import { Database } from "@/storage/db"
import { Session } from "./index"
import { setSessionTitleFromFirstUserMessage } from "./first-message-title"
import { SessionInbox } from "./inbox"
import type { Message } from "./message"
import {
  claimPreparedUserMessageRuntime,
  consumePersistedUserMessageReceipt,
  materializeUserMessage,
  persistMaterializedUserMessageInTransaction,
  prepareUserMessage,
  type MaterializedUserMessage,
} from "./prompt/parts"
import type { PromptInput } from "./prompt/schema"

export interface AdmittedInboxBatch {
  readonly claim: SessionInbox.ActiveClaim
  readonly messages: readonly Message.WithParts[]
}

function entryToPromptInput(session: Pick<Session.Info, "id" | "projectID">, entry: SessionInbox.Entry): PromptInput {
  return {
    sessionID: session.id,
    author: entry.author,
    agent: entry.agent,
    ...(entry.model ? { model: entry.model } : {}),
    parts: entry.parts,
    extra: {
      ...(entry.metadata ?? {}),
      sessionInboxItemID: entry.id,
      ...(entry.requestID ? { sessionInboxRequestID: entry.requestID } : {}),
      sessionInboxSourceKind: entry.sourceKind,
    },
    byteMaterializationProjectID: session.projectID,
  }
}

/**
 * Materialize an already-claimed SessionInbox batch into canonical User Messages
 * and mark the claim `admitted` inside one SQLite immediate transaction.
 * If preparation, materialization, or cancellation fails before commit, the
 * claim is returned intact to the head of `next_turn`.
 */
export async function admitClaimedInboxBatch(input: {
  session: Pick<Session.Info, "id" | "projectID">
  claim: SessionInbox.ActiveClaim
  abort: AbortSignal
}): Promise<AdmittedInboxBatch> {
  const { session, claim, abort } = input
  let committed = false
  try {
    abort.throwIfAborted()
    const promptInputs = claim.items.map((entry) => entryToPromptInput(session, entry))
    const prepared = [await prepareUserMessage(promptInputs[0]!)]
    using _runtimeClaim = claimPreparedUserMessageRuntime(prepared[0]!)
    for (const promptInput of promptInputs.slice(1)) {
      abort.throwIfAborted()
      prepared.push(await prepareUserMessage(promptInput))
    }

    const materialized: MaterializedUserMessage[] = []
    for (let index = 0; index < promptInputs.length; index++) {
      abort.throwIfAborted()
      materialized.push(await materializeUserMessage(promptInputs[index]!, { prepared: prepared[index]! }))
    }

    abort.throwIfAborted()
    const { persisted, viewAfter } = Database.immediateTransaction((db) => {
      const admittedMessageIDs: string[] = []
      const handles = materialized.map((item, index) => {
        const entry = claim.items[index]!
        return persistMaterializedUserMessageInTransaction(item, {
          deliveryLane: entry.lane,
          skipPendingDelivery: true,
          commitBundle: (message) => {
            admittedMessageIDs.push(message.id)
          },
        })
      })
      const viewAfter = SessionInbox.markAdmittedInTransaction(db, {
        sessionID: session.id,
        claimID: claim.claimID,
        admittedMessageIDs,
      })
      return { persisted: handles, viewAfter }
    })
    committed = true

    const messages: Message.WithParts[] = []
    for (let index = 0; index < persisted.length; index++) {
      const receipt = await persisted[index]!.complete()
      messages.push(consumePersistedUserMessageReceipt(promptInputs[index]!, receipt))
    }

    await clearRewindCursorForSession(session.id)
    for (const message of messages) {
      await setSessionTitleFromFirstUserMessage({
        sessionID: session.id,
        messageID: message.info.id,
        parts: message.parts,
      })
    }
    await Session.touch(session.id)
    SessionInbox.publishCurrentView(session.id, { activeExecution: true })
    void viewAfter
    return { claim, messages }
  } catch (error) {
    if (!committed) {
      SessionInbox.returnClaim({
        sessionID: session.id,
        claimID: claim.claimID,
        reason: abort.aborted ? "aborted_before_admission" : "failed_before_admission",
        activeExecution: !abort.aborted,
      })
    }
    throw error
  }
}

export async function claimAndAdmitSessionInbox(input: {
  session: Pick<Session.Info, "id" | "projectID">
  target: SessionInbox.Lane
  ownerGeneration: string
  abort: AbortSignal
}): Promise<AdmittedInboxBatch | undefined> {
  if (input.abort.aborted) return undefined
  const claimed = SessionInbox.claim({
    sessionID: input.session.id,
    target: input.target,
    ownerGeneration: input.ownerGeneration,
  })
  if (!claimed) return undefined
  return admitClaimedInboxBatch({
    session: input.session,
    claim: claimed.claim,
    abort: input.abort,
  })
}

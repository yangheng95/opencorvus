import { provideInitializedProjectExecution } from "../../project/independent-project-execution"
import { Session } from ".."
import { SessionContext } from "../context"
import {
  consumePersistedUserMessageReceipt,
  claimPreparedUserMessageRuntime,
  materializeUserMessage,
  persistMaterializedUserMessage,
  persistMaterializedUserMessageBatchInTransaction,
  prepareUserMessage,
  type PersistedUserMessageReceipt,
  type PromptContinuation,
  type UserMessagePersistenceHooks,
} from "./parts"
import type { PromptInput } from "./schema"
import type { Message } from "../message"
import { Database } from "@/storage/db"

export type NoReplyUserMessageSequenceEntry = {
  input: PromptInput
  hooks?: Omit<UserMessagePersistenceHooks, "prepared">
}

/**
 * Publish a bounded sequence of real user Messages as one durable visibility
 * cut. This is reserved for host-authored participant sequences that must be
 * visible together before a runtime wake is allowed to start generation.
 */
export async function persistNoReplyUserMessageSequence(
  entries: readonly NoReplyUserMessageSequenceEntry[],
): Promise<void> {
  if (entries.length === 0) throw new Error("No-reply user Message sequence must not be empty")
  const sessionID = entries[0]!.input.sessionID
  for (const entry of entries) {
    if (entry.input.sessionID !== sessionID) {
      throw new Error("No-reply user Message sequence must target exactly one Session")
    }
    if (entry.input.noReply !== true) {
      throw new Error(`No-reply user Message sequence entry for Session ${sessionID} must set noReply=true`)
    }
    if (entry.input.tools && Object.keys(entry.input.tools).length > 0) {
      throw new Error(`No-reply user Message sequence cannot mutate Session capability rules`)
    }
  }

  // One transaction publishes the entire sequence. Withdrawal of any input
  // also ends preparation of the other inputs in that transaction.
  const signals = entries.flatMap(({ hooks }) => hooks?.signal ? [hooks.signal] : [])
  const signal = signals.length ? AbortSignal.any(signals) : undefined
  signal?.throwIfAborted()
  const prepared = [await prepareUserMessage(entries[0]!.input)]
  using runtimeClaim = claimPreparedUserMessageRuntime(prepared[0]!)
  for (const entry of entries.slice(1)) prepared.push(await prepareUserMessage(entry.input))

  const materialized: Awaited<ReturnType<typeof materializeUserMessage>>[] = []
  for (let index = 0; index < entries.length; index++) {
    materialized.push(await materializeUserMessage(entries[index]!.input, { prepared: prepared[index]!, signal }))
  }

  Database.immediateTransaction(() =>
    persistMaterializedUserMessageBatchInTransaction(materialized, index => entries[index]!.hooks),
  )
}

type PromptRuntime = {
  loop: (input: { sessionID: string; reply_to_message_id: string; peer_wait_signal?: AbortSignal }) => Promise<Message.WithParts>
}

export async function continuePersistedUserMessage(
  input: PromptInput,
  receipt: PersistedUserMessageReceipt,
  runtime: PromptRuntime & PromptContinuation,
) {
  const message = consumePersistedUserMessageReceipt(input, receipt, runtime)
  if (input.noReply === true) return message

  const session = await Session.get(input.sessionID)
  runtime.signal?.throwIfAborted()
  return SessionContext.provide(session, () => provideInitializedProjectExecution({
    directory: session.directory,
    signal: runtime.signal,
    fn: () => runtime.loop({
      sessionID: input.sessionID,
      reply_to_message_id: message.info.id,
      peer_wait_signal: runtime.signal,
    }),
  }))
}

export async function runSessionPrompt(
  input: PromptInput,
  runtime: PromptRuntime & UserMessagePersistenceHooks,
) {
  runtime.signal?.throwIfAborted()
  const prepared = runtime.prepared ?? await prepareUserMessage(input)
  using runtimeClaim = claimPreparedUserMessageRuntime(prepared)
  const materialized = await materializeUserMessage(input, { prepared, signal: runtime.signal })
  const receipt = await persistMaterializedUserMessage(materialized, runtime)
  return await continuePersistedUserMessage(input, receipt, {
    ...runtime,
    prepared,
    runtimeClaim,
  })
}

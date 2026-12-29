import { EffectiveConfig } from "@/config/effective"
import { NamedError } from "@opencorvus-ai/util/error"
import { resolveSessionMessageIdentity } from "./message-identity"
import { consumedWakeControls, reasonExtra } from "./wake-reason"
import { conversationExecutionPrompt } from "@/chat/identity"
import {
  currentMissionExecutionClosure,
  currentMissionExecutionClosureInTransaction,
  missionOperatorAttachmentInputs,
  missionOperatorWakeReason,
  prepareMissionInboxReopen,
} from "@/mission/execution-closure"
import { requireMissionSession } from "@/mission/session"
import { PanelSurface } from "@/panel/capability"
import { AttachmentStore } from "@/storage/attachment-store"
import { Database } from "@/storage/db"
import { Session } from "./index"
import { SessionInbox } from "./inbox"
import {
  claimPreparedUserMessageRuntime,
  materializeUserMessage,
  persistMaterializedUserMessageBatchInTransaction,
  prepareUserMessage,
  preflightUserMessageModel,
  type MaterializedUserMessage,
} from "./prompt/parts"
import type { PromptInput } from "./prompt/schema"
import { SessionPromptOwner } from "./prompt/owner"
import { SessionPromptState } from "./prompt/state"
import { SessionStatus } from "./status"
import { classifyPromptFile } from "./text-mime"

/** Verify original bytes only for a new submission. Materialization opens them again at claim time. */
export async function preflightInboxAttachments(
  projectID: string,
  parts: readonly SessionInbox.PartInput[],
  signal?: AbortSignal,
) {
  const verify = AttachmentStore.userInputReferences(signal)
  for (const part of parts) {
    if (part.type !== "file" || classifyPromptFile(part, "session.inbox file part").kind !== "stored") continue
    await verify({ projectID, url: part.url, mime: part.mime })
  }
}

// Resolve before enqueue, then revalidate at claim through prepareUserMessage.
// Existing request IDs go to the transactional equality/conflict check even
// when the original selection has since disappeared from the catalog.
export async function preflightInboxSelection(
  session: Session.Info,
  input: Pick<SessionInbox.EnqueueInput, "requestID" | "agent" | "variant" | "model" | "parts"> & { wakeup?: boolean },
  signal?: AbortSignal,
) {
  const layers = await EffectiveConfig.layers({ sessionID: session.id, expectedProjectID: session.projectID })
  const config = await layers.effective()
  const identity = await resolveSessionMessageIdentity({ session, requestedAgentID: input.agent, config })
  if (input.requestID && SessionInbox.hasRequest(session.id, input.requestID)) return identity
  if (input.model !== undefined || input.variant !== undefined || input.wakeup === true) {
    await preflightUserMessageModel({
      prompt: { sessionID: session.id, model: input.model, variant: input.variant },
      config,
      identity,
      layers,
      requireAvailableModel: input.model !== undefined,
    })
  }
  await preflightInboxAttachments(session.projectID, input.parts, signal)
  return identity
}

function entryToPromptInput(session: Session.Info, entry: SessionInbox.Entry): PromptInput {
  const explicitMessageID =
    typeof entry.metadata?.sessionInboxMessageID === "string" ? entry.metadata.sessionInboxMessageID : undefined
  const base: PromptInput = {
    sessionID: session.id,
    ...(explicitMessageID ? { messageID: explicitMessageID } : {}),
    author: entry.author,
    agent: entry.agent,
    ...(entry.model ? { model: entry.model } : {}),
    ...(entry.variant
      ? { variant: entry.variant }
      : entry.metadata?.sessionInboxExplicitBaseVariant === true
        ? { variant: null }
        : {}),
    ...(entry.metadata?.sessionInboxTools ? { tools: entry.metadata.sessionInboxTools as Record<string, boolean> } : {}),
    ...(entry.metadata?.sessionInboxIncludeMcpTools !== undefined
      ? { includeMcpTools: Boolean(entry.metadata.sessionInboxIncludeMcpTools) }
      : {}),
    ...(entry.metadata?.sessionInboxFormat ? { format: entry.metadata.sessionInboxFormat as PromptInput["format"] } : {}),
    parts: entry.parts,
    extra: {
      ...(entry.metadata ?? {}),
      sessionInboxItemID: entry.id,
      ...(entry.requestID ? { sessionInboxRequestID: entry.requestID } : {}),
      sessionInboxSourceKind: entry.sourceKind,
    },
    byteMaterializationProjectID: session.projectID,
  }
  if (session.kind === "mission") {
    const surface = PanelSurface.safeParse(base.extra?.surface)
    if (!surface.success) {
      return {
        ...base,
        extra: {
          ...base.extra,
          surface: "panel",
        },
      }
    }
  }
  return conversationExecutionPrompt(session, base, typeof base.extra?.taskID === "string" ? base.extra.taskID : undefined)
}

async function prepareInboxReopen(sessionID: string, entry: SessionInbox.Entry, prompt: PromptInput, resumeFrom?: string) {
  const current = currentMissionExecutionClosure(sessionID)
  const session = await requireMissionSession(sessionID)
  if (current?.state === "opened") return { openingID: current.eventID }
  if (current?.state !== "closed" || current.eventID !== resumeFrom || current.missionID !== session.missionID ||
    !SessionInbox.isMissionOperator(entry)) {
    throw new Error(`Mission ${session.missionID} requires a current operator resume to admit its inbox`)
  }
  const text = prompt.parts.find((part) => part.type === "text")
  const admission = prepareMissionInboxReopen({
    closure: current,
    itemID: entry.id,
    acceptedInput: {
      text: text?.text ?? "",
      model: entry.model ? `${entry.model.providerID}/${entry.model.modelID}` : null,
      ...(entry.variant ? { variant: entry.variant } : {}),
      attachments: missionOperatorAttachmentInputs(prompt.parts.filter((part) => part.type === "file")),
      configPatch: {},
      context: { surface: "session.inbox", itemID: entry.id, parts: entry.parts },
    },
  })
  const reason = missionOperatorWakeReason(admission, session.missionID)
  prompt.messageID = admission.messageID
  prompt.extra = { ...prompt.extra, ...reasonExtra(reason) }
  prompt.parts = text
    ? prompt.parts.map((part) => part === text ? { ...part, id: admission.textPartID } : part)
    : [{ id: admission.textPartID, type: "text", text: "" }, ...prompt.parts]
  return { reopen: { admission, controls: consumedWakeControls(reason, admission.controlID) } }
}

function admissionFailure(error: unknown, itemID: string): SessionInbox.AdmissionFailure {
  if (error instanceof NamedError) {
    const { name, data } = error.toObject()
    const message = data && typeof data === "object" && "message" in data && typeof data.message === "string"
      ? data.message : error.message
    return { itemID, name, message, data }
  }
  if (error instanceof Error) return { itemID, name: error.name, message: error.message }
  return { itemID, name: "UnknownError", message: String(error) }
}

/**
 * Claim inputs and commit the canonical messages and admission under the same
 * owner generation. Failure before commit returns the batch to next_turn.
 */
export async function claimAndAdmitSessionInbox(input: {
  session: Session.Info
  resumeMissionFrom?: string
  target: SessionInbox.Lane
  ownerGeneration: string
  abort: AbortSignal
}): Promise<boolean> {
  const { session, abort } = input
  if (abort.aborted) return false
  const claimed = SessionInbox.claim({
    sessionID: session.id,
    target: input.target,
    ownerGeneration: input.ownerGeneration,
    resumeMissionFrom: input.resumeMissionFrom,
  })
  if (!claimed) return false
  SessionStatus.markContinuingPromptGeneration(session.id, abort)
  const { claim } = claimed
  let committed = false
  // A next_step claim can include several inputs. Attribute a part failure to its own input.
  let admitting = claim.items[0]!
  try {
    abort.throwIfAborted()
    const promptInputs = claim.items.map((entry) => entryToPromptInput(session, entry))
    const occurrence = session.kind === "mission"
      ? await prepareInboxReopen(session.id, claim.items[0]!, promptInputs[0]!, input.resumeMissionFrom)
      : undefined
    const reopen = occurrence?.reopen
    const prepared = [await prepareUserMessage(promptInputs[0]!)]
    using _runtimeClaim = claimPreparedUserMessageRuntime(prepared[0]!)
    for (const promptInput of promptInputs.slice(1)) {
      abort.throwIfAborted()
      admitting = claim.items[prepared.length]!
      prepared.push(await prepareUserMessage(promptInput))
    }

    const materialized: MaterializedUserMessage[] = []
    for (let index = 0; index < promptInputs.length; index++) {
      abort.throwIfAborted()
      admitting = claim.items[index]!
      materialized.push(await materializeUserMessage(promptInputs[index]!, { prepared: prepared[index]!, signal: abort }))
    }

    admitting = claim.items[0]!
    abort.throwIfAborted()
    Database.immediateTransaction((db) => {
      SessionPromptOwner.requireGenerationInTransaction(db, session.id, claim.ownerGeneration)
      if (occurrence && !reopen) {
        const current = currentMissionExecutionClosureInTransaction(db, session.id)
        if (current?.state !== "opened" || current.eventID !== occurrence.openingID) {
          throw new Error(`Mission execution occurrence ${occurrence.openingID} was superseded before inbox admission`)
        }
      }
      persistMaterializedUserMessageBatchInTransaction(materialized, index => {
        const entry = claim.items[index]!
        const wake = index === 0 ? reopen : undefined
        return {
          deliveryLane: entry.lane,
          skipPendingDelivery: true,
          controls: wake?.controls,
          preflightBundle: wake?.admission.preflightBundle,
          commitBundle: wake?.admission.commitBundle,
        }
      })
      SessionInbox.markAdmittedInTransaction(db, {
        sessionID: session.id,
        claimID: claim.claimID,
        admittedMessageIDs: materialized.map(message => message.info.id),
      })
    })
    committed = true
    if (reopen) SessionPromptState.bindPromptOwnerLifecycle(session.id, abort, reopen.admission.ownerLifecycle)
    return true
  } catch (error) {
    if (!committed) {
      SessionInbox.returnClaim({
        sessionID: session.id,
        claimID: claim.claimID,
        reason: abort.aborted ? "aborted_before_admission" : "failed_before_admission",
        failedWakeSeq: abort.aborted ? undefined : claimed.wakeSeq,
        activeExecution: error instanceof SessionPromptOwner.GenerationLostError ? undefined : !abort.aborted,
        ...(!abort.aborted ? { failure: admissionFailure(error, admitting.id) } : {}),
      })
    }
    throw error
  }
}

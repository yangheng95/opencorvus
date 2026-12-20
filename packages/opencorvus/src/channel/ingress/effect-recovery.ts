import { EngineTaskTable } from "@/engine/engine.sql"
import { EngineService } from "@/task-api"
import { ControlMessage } from "@/control/message"
import { Database, eq } from "@/storage/db"
import {
  acquireControlLeaseInTransaction,
  controlLeaseAuthorityInTransaction,
  sameControlLeaseAuthority,
} from "@/engine/control-lease"
import { ChannelIngressOutcomeTable } from "../channel.sql"
import { BusPublicationOutboxTable } from "@/bus/bus.sql"
import { readPermissionRequestFacts } from "@/permission/ledger-facts"
import { Question } from "@/question"
import { joinProcessLiveness, observeProcessLiveness } from "@/engine/process-liveness"
import z from "zod"
import { type Accepted, CHANNEL_CAUSATION_SOURCE, ChannelIngressResult } from "./schema"
import {
  assertCurrentOwner,
  inspectAccepted,
  ChannelIngressProcessingError,
  ChannelIngressOutcomeUnknownError,
} from "./inspection"
import { originalInteraction, permissionResolutionMessage } from "./effect-execution"
import { endOriginalLeaseOnError, settleOutcome } from "./settlement"

async function recoverEffect(accepted: Accepted): Promise<z.output<typeof ChannelIngressResult> | undefined> {
  if (!accepted.effect) return
  if (accepted.effect.kind === "control")
    return ControlMessage.recover({
      projectID: accepted.project_id,
      causation: { source: CHANNEL_CAUSATION_SOURCE, occurrenceID: accepted.id },
    })
  const effect = accepted.effect
  const interaction = originalInteraction(effect)
  if (effect.type === "permission") {
    const facts = Database.use((db) => readPermissionRequestFacts(db, effect.requestID))
    if (
      !facts?.authority ||
      facts.request.projectID !== accepted.project_id ||
      facts.request.taskID !== effect.taskID ||
      facts.request.sessionID !== effect.sessionID ||
      interaction.status === "pending"
    )
      return
    const message = permissionResolutionMessage({
      id: interaction.id,
      type: "permission",
      status: interaction.status,
      response: interaction.response,
    } as Awaited<ReturnType<typeof EngineService.replyUserInteraction>>)
    return { kind: "interaction", message, task_id: effect.taskID, interaction_id: effect.interactionID }
  }
  if (interaction.source_kind !== "bus_question") {
    if (
      interaction.source_kind !== null ||
      interaction.source_id !== null ||
      !interaction.payload.activity_reconciliation ||
      interaction.status !== "answered"
    )
      return
    const owner = Database.use((db) =>
      db
        .select({ projectID: EngineTaskTable.project_id })
        .from(EngineTaskTable)
        .where(eq(EngineTaskTable.id, effect.taskID))
        .get(),
    )
    if (owner?.projectID !== accepted.project_id) return
    const acknowledgement = z
      .object({
        answers: z.array(z.array(z.literal("acknowledge_unknown")).length(1)).length(1),
        user_input: z.object({
          surface: z.literal("channel.question"),
          text: z.string(),
          structured: z.object({ message: z.string() }),
        }),
      })
      .safeParse(interaction.response)
    if (
      !acknowledgement.success ||
      acknowledgement.data.user_input.text !== accepted.input.text ||
      acknowledgement.data.user_input.structured.message !== accepted.input.text
    )
      return
    return {
      kind: "interaction",
      message: "Answer recorded.",
      task_id: effect.taskID,
      interaction_id: effect.interactionID,
    }
  }
  const facts = Question.publicationFacts({
    projectID: accepted.project_id,
    sessionID: effect.sessionID,
    requestID: effect.requestID,
  })
  if (facts.terminal?.type !== "question.replied" || interaction.status !== "answered") return
  const terminal = Database.use((db) =>
    db
      .select()
      .from(BusPublicationOutboxTable)
      .where(eq(BusPublicationOutboxTable.occurrence_id, facts.terminal!.occurrenceID))
      .get(),
  )
  if (
    terminal?.causation?.source !== CHANNEL_CAUSATION_SOURCE ||
    terminal.causation.occurrenceID !== accepted.id ||
    facts.terminal.properties.userInput?.surface !== "channel.question" ||
    facts.terminal.properties.userInput.text !== accepted.input.text
  )
    return
  return {
    kind: "interaction",
    message: "Answer recorded.",
    task_id: effect.taskID,
    interaction_id: effect.interactionID,
  }
}

export async function recoverAccepted(accepted: Accepted, processOwner: ReturnType<typeof joinProcessLiveness>) {
  assertCurrentOwner(accepted)
  const authority = (db: Database.TxOrDb) =>
    controlLeaseAuthorityInTransaction(
      db,
      "effect",
      accepted.id,
      () => new ChannelIngressOutcomeUnknownError(accepted.request_id, inspectAccepted(accepted)),
    )
  const previous = Database.use(authority)
  let supersedeLeaseID: string | undefined
  if (previous && !previous.released) {
    let liveness: string
    try {
      liveness = observeProcessLiveness(previous.lease.owner_occurrence_id)
    } catch {
      throw new ChannelIngressOutcomeUnknownError(accepted.request_id, inspectAccepted(accepted))
    }
    if (liveness !== "dead_or_reused") throw new ChannelIngressProcessingError(inspectAccepted(accepted))
    supersedeLeaseID = previous.lease.id
  }
  const result = await recoverEffect(accepted)
  if (!result) throw new ChannelIngressOutcomeUnknownError(accepted.request_id, inspectAccepted(accepted))
  const claim = Database.immediateTransaction((db) => {
    assertCurrentOwner(accepted)
    const existing = db
      .select()
      .from(ChannelIngressOutcomeTable)
      .where(eq(ChannelIngressOutcomeTable.request_id, accepted.id))
      .get()
    if (existing) return { result: ChannelIngressResult.parse(existing.result) }
    processOwner.assertOwnedInTransaction(db, processOwner.occurrenceID)
    if (!sameControlLeaseAuthority(authority(db), previous))
      throw new ChannelIngressProcessingError(inspectAccepted(accepted))
    const lease = acquireControlLeaseInTransaction(db, {
      target: "effect",
      targetID: accepted.id,
      ownerOccurrenceID: processOwner.occurrenceID,
      now: Date.now(),
      leaseMilliseconds: 120_000,
      supersedeLeaseID,
    })
    if (!lease.acquired) throw new ChannelIngressProcessingError(inspectAccepted(accepted))
    return { lease: lease.lease }
  })
  if (claim.result) return claim.result
  try {
    return settleOutcome(accepted, result, claim.lease!, processOwner.occurrenceID)
  } catch (error) {
    endOriginalLeaseOnError(accepted, claim.lease!, processOwner.occurrenceID)
    throw error
  }
}

import { Database, and, eq } from "@/storage/db"
import { Identifier } from "@/id/id"
import { acquireControlLeaseInTransaction } from "@/engine/control-lease"
import { requireTaskInCurrentProject } from "@/engine/task-project-read"
import { Instance } from "@/project/instance"
import { Provider } from "@/provider/provider"
import { ChannelId } from "./catalog"
import { ChannelIngressAcceptedTable } from "./channel.sql"
import { Bus } from "@/bus"
import { ProjectTable } from "@/project/project.sql"
import { joinProcessLiveness } from "@/engine/process-liveness"
import { currentRuntimeOccurrenceID } from "@/runtime/process-occurrence"
import { hasAuthoredInput } from "@/control/message-schema"
import { validateChannelDestination } from "@opencorvus-ai/channel-config"
import z from "zod"
import {
  CHANNEL_CAUSATION_SOURCE,
  ChannelIngressInput,
  ChannelIngressResult,
  ChannelIngressValidationError as ChannelIngressValidationErrorDef,
} from "./ingress/schema"
import { inspect as inspectIngress, assertCurrentOwner } from "./ingress/inspection"
import { bindingsByTaskID as taskBindings, ChannelBindingTargetUnavailableError } from "./ingress/bindings"
import { selectEffect } from "./ingress/effect-selection"
import {
  executeMessage,
  preflightChannelAttachments,
  prepareControlMessageInput,
  toControlAttachment,
} from "./ingress/effect-execution"
import { recoverAccepted } from "./ingress/effect-recovery"
import { conversationRoot } from "./ingress/delivery"
import { recordOutcome, findOutcome, settleOutcome, endOriginalLeaseOnError } from "./ingress/settlement"

export {
  ChannelIngressInput,
  ChannelIngressResult,
  ChannelIngressInspection,
  ChannelIngressInspectionQuery,
  ChannelIngressConflict,
} from "./ingress/schema"
export { ChannelBindingTargetUnavailableError } from "./ingress/bindings"
export {
  ChannelIngressOutcomeUnknownError,
  ChannelIngressProcessingError,
  ChannelIngressOwnerConflictError,
} from "./ingress/inspection"

class ChannelIngressPayloadConflictError extends Error {
  override readonly name = "ChannelIngressPayloadConflictError"

  constructor(readonly requestID: string, readonly acceptedID: string) {
    super("Channel ingress request " + requestID + " replay changed its payload")
  }

  toObject() {
    return {
      name: this.name,
      data: {
        code: "CHANNEL_INGRESS_PAYLOAD_CONFLICT",
        message: this.message,
        requestID: this.requestID,
        acceptedID: this.acceptedID,
      },
    }
  }
}

class ChannelIngressProjectContextConflictError extends Error {
  override readonly name = "ChannelIngressProjectContextConflictError"
  constructor(
    readonly context: {
      requestID: string
      projectID: string
      contextGeneration: string
      currentGeneration: string | null
    },
  ) {
    super(`Channel ingress Project ${context.projectID} execution context belongs to an unavailable occurrence`)
  }
  toObject() {
    return {
      name: this.name,
      data: { code: "CHANNEL_INGRESS_PROJECT_CONTEXT_CONFLICT", message: this.message, ...this.context },
    }
  }
}

export namespace ChannelIngress {
  let afterEffectBeforeOutcome: (() => void) | undefined
  let beforeEffect: (() => void | Promise<void>) | undefined

  export interface MessageOptions {
    defaultSource?: string
  }

  export async function message(raw: z.input<typeof ChannelIngressInput>, options?: MessageOptions) {
    const input = ChannelIngressInput.parse(raw)
    return executeOwnedMessage(input, options)
  }

  function payload(input: z.output<typeof ChannelIngressInput>): Record<string, unknown> {
    const { platform: _platform, request_id: _requestID, ...owned } = input
    return owned
  }

  export const ChannelIngressValidationError = ChannelIngressValidationErrorDef
  export const BindingTargetUnavailableError = ChannelBindingTargetUnavailableError

  function assertValidDestination(input: z.output<typeof ChannelIngressInput>) {
    const issue = validateChannelDestination({
      platform: input.platform,
      channel: input.channel,
      thread: input.thread,
      reply_to: input.reply_to,
    })
    if (issue) {
      throw new ChannelIngressValidationError({
        path: issue.field,
        message: issue.message,
      })
    }
  }

  async function executeOwnedMessage(input: z.output<typeof ChannelIngressInput>, options?: MessageOptions) {
    const acceptedID = Identifier.deterministic(
      "call",
      `channel-ingress\0${Instance.project.id}\0${input.platform}\0${input.request_id}`,
    )
    const rawThread = input.thread
    const serialized = JSON.stringify(payload(input))
    const processOwner = joinProcessLiveness(currentRuntimeOccurrenceID())
    try {
      // Preserve idempotent replay priority before running fresh-admission preflight checks.
      const prior = Database.use((db) =>
        db.select().from(ChannelIngressAcceptedTable).where(eq(ChannelIngressAcceptedTable.id, acceptedID)).get(),
      )
      if (!prior) {
        assertValidDestination(input)
        if (input.attachments.length > 0) {
          await preflightChannelAttachments(input.attachments)
        }
        if (input.model) {
          const parsed = Provider.parseModel(input.model)
          await Provider.getModel(parsed.providerID, parsed.modelID)
        }
      }
      const accepted = Database.immediateTransaction((db) => {
        const project = db.select().from(ProjectTable).where(eq(ProjectTable.id, Instance.project.id)).get()
        const current = db
          .select()
          .from(ChannelIngressAcceptedTable)
          .where(eq(ChannelIngressAcceptedTable.id, acceptedID))
          .get()
        if (current) {
          // Compare the effective contract while retaining the original immutable evidence bytes.
          const original = ChannelIngressInput.strip().parse({
            ...current.input,
            platform: current.platform,
            request_id: current.request_id,
          })
          if (JSON.stringify(payload(original)) !== serialized) {
            throw new ChannelIngressPayloadConflictError(input.request_id, current.id)
          }
          return { row: current, created: false as const }
        }
        if (project?.generation !== Instance.projectGeneration)
          throw new ChannelIngressProjectContextConflictError({
            requestID: input.request_id,
            projectID: Instance.project.id,
            contextGeneration: Instance.projectGeneration,
            currentGeneration: project?.generation ?? null,
          })
        // Keep the exact provider input for replay and early admission evidence.
        // Resolve its reference exactly once inside the accepting writer.
        const root = input.reply_to ? conversationRoot(db, input.platform, input.channel, input.thread) : input.thread
        input = { ...input, thread: root }
        assertValidDestination(input)
        const selection = selectEffect(input)
        if (selection.effect?.kind === "control" && !hasAuthoredInput(input.text, input.attachments)) {
          throw new ChannelIngressValidationError({
            path: "text",
            message: "Control message requires text or an attachment",
          })
        }
        if (selection.effect?.kind === "control" && selection.effect.taskID) {
          // Verify explicit or bound target task ownership before recording durable acceptance.
          requireTaskInCurrentProject(selection.effect.taskID)
        }
        const attachments = selection.effect?.kind === "control"
          ? input.attachments.map((attachment, index) => {
              try {
                return toControlAttachment(attachment)
              } catch (error) {
                throw new ChannelIngressValidationError({
                  path: `attachments[${index}]`,
                  message: error instanceof Error ? error.message : String(error),
                })
              }
            })
          : []
        const preparedControl =
          selection.effect?.kind === "control"
            ? prepareControlMessageInput(input, selection.effect, attachments, options?.defaultSource)
            : undefined
        const row = {
          id: acceptedID,
          project_id: Instance.project.id,
          project_generation: Instance.projectGeneration,
          effect: selection.effect ?? null,
          platform: input.platform,
          request_id: input.request_id,
          input: {
            ...JSON.parse(serialized),
            ...(root !== rawThread ? { conversation_root: root } : {}),
          } as Record<string, unknown>,
          time_created: Date.now(),
        }
        db.insert(ChannelIngressAcceptedTable).values(row).run()
        if (selection.result) {
          recordOutcome(db, row, selection.result, row.time_created)
          return { row, created: true as const, result: selection.result }
        }
        processOwner.assertOwnedInTransaction(db, processOwner.occurrenceID)
        const lease = acquireControlLeaseInTransaction(db, {
          target: "effect",
          targetID: row.id,
          ownerOccurrenceID: processOwner.occurrenceID,
          now: Date.now(),
          leaseMilliseconds: 120_000,
        })
        if (!lease.acquired) throw new Error(`New Channel ingress ${row.id} already has an effect owner`)
        return { row, created: true as const, lease: lease.lease, attachments, preparedControl }
      })
      assertCurrentOwner(accepted.row)
      const outcome = findOutcome(accepted.row.id)
      if (outcome) return ChannelIngressResult.parse(outcome.result)
      if (!accepted.created) return await recoverAccepted(accepted.row, processOwner)
      const lease = accepted.lease!
      try {
        await beforeEffect?.()
        assertCurrentOwner(accepted.row)
        const result = await Bus.withCausation(
          { source: CHANNEL_CAUSATION_SOURCE, occurrenceID: accepted.row.id },
          () =>
            executeMessage(
              input,
              accepted.row.effect!,
              accepted.attachments!,
              options?.defaultSource,
              accepted.preparedControl,
            ),
        )
        afterEffectBeforeOutcome?.()
        return settleOutcome(accepted.row, result, lease, processOwner.occurrenceID)
      } catch (error) {
        endOriginalLeaseOnError(accepted.row, lease, processOwner.occurrenceID)
        throw error
      }
    } finally {
      processOwner.release()
    }
  }

  export async function recover(input: {
    platform: z.output<typeof ChannelId>
    requestID: string
  }): Promise<z.output<typeof ChannelIngressResult>> {
    const requestID = input.requestID.trim()
    const accepted = Database.use((db) =>
      db
        .select()
        .from(ChannelIngressAcceptedTable)
        .where(
          and(
            eq(ChannelIngressAcceptedTable.project_id, Instance.project.id),
            eq(ChannelIngressAcceptedTable.platform, input.platform),
            eq(ChannelIngressAcceptedTable.request_id, requestID),
          ),
        )
        .get(),
    )
    if (!accepted) throw new Error(`Channel ingress request not found: ${requestID}`)
    assertCurrentOwner(accepted)
    const existing = findOutcome(accepted.id)
    if (existing) return ChannelIngressResult.parse(existing.result)
    const processOwner = joinProcessLiveness(currentRuntimeOccurrenceID())
    try {
      return await recoverAccepted(accepted, processOwner)
    } finally {
      processOwner.release()
    }
  }

  export const inspect = inspectIngress
  export const bindingsByTaskID = taskBindings

  export namespace TestHooks {
    export function replaceBeforeEffect(fn: () => void | Promise<void>) {
      const previous = beforeEffect
      beforeEffect = fn
      return {
        [Symbol.dispose]() {
          beforeEffect = previous
        },
      }
    }
    export function replaceAfterEffectBeforeOutcome(fn: () => void) {
      const previous = afterEffectBeforeOutcome
      afterEffectBeforeOutcome = fn
      return {
        [Symbol.dispose]() {
          afterEffectBeforeOutcome = previous
        },
      }
    }
  }
}

import { type RuntimeProfileFeatures } from "@/runtime/extension-host"
import { Database, and, eq, inArray, isNotNull, notExists } from "../storage/db"
import { BusPublicationDeliveryReceiptTable, BusPublicationDeliveryTable } from "./bus.sql"
import { EventJobTable } from "../scheduler/event.sql"
import { type DurableRow, type DurablePhase, ownerVerifierID } from "./outbox-facts"
import { state } from "./bus-subscriptions"
import { GlobalBus } from "./global"
import { recordEnvelope } from "./bus-publication"

export const deliveryPhases = ["exact", "wildcard", "global"] as const

// An immutable event type determines the business phases even for a
// pre-bootstrap writer or an outbox row with no delivery requests yet.
const interactions = ["permission.asked", "permission.replied", "permission.terminated",
  "question.asked", "question.replied", "question.rejected", "question.expired", "question.abandoned"]
const messageBridge = ["message.updated", "message.part.updated", "message.removed", "message.part.removed",
  "message.part.delta", "todo.updated", "agent.execution.lifecycle"]
const controlPhases = {
  exact: new Set([...interactions, ...messageBridge, "message.moved"]),
  wildcard: new Set([...interactions, "session.diff", "config.changed", "session.inbox.updated"]),
  global: new Set([...messageBridge.filter(type => type !== "agent.execution.lifecycle"), "session.error"]),
}

export function configureDelivery(features: Readonly<RuntimeProfileFeatures>) {
  state().features = features
}

export function requiresControl(type: string) {
  return Object.values(controlPhases).some(types => types.has(type))
}

export function deferredPhases(row: DurableRow) {
  const { features, durableSubscriptions } = state()
  const deferred = new Set<DurablePhase>()
  if (!features.taskControlPlane) {
    for (const phase of deliveryPhases) {
      if (controlPhases[phase].has(row.event_type)) deferred.add(phase)
    }
  }
  if (!features.memoryOrganizer && row.event_type === "project.memory.organize.requested") deferred.add("exact")
  Database.use(db => {
    if ((!features.taskControlPlane || !features.schedulers) &&
        db.select({ id: EventJobTable.id }).from(EventJobTable).where(eq(EventJobTable.project_id, row.project_id)).limit(1).get()) {
      deferred.add("wildcard")
    }
    const table = BusPublicationDeliveryTable
    const receipt = BusPublicationDeliveryReceiptTable
    // A terminal subscriber receipt survives unmount and restart. Only an
    // outstanding effect can require that particular subscriber to return.
    const terminal = db.select({ id: receipt.id }).from(receipt).where(and(
      eq(receipt.occurrence_id, table.occurrence_id),
      eq(receipt.phase, table.phase),
      eq(receipt.subscriber_id, table.subscriber_id),
      inArray(receipt.outcome, ["succeeded", "ignored"]),
    ))
    let globalIDs: Set<string> | undefined
    for (const request of db.select({ phase: table.phase, id: table.subscriber_id }).from(table)
      .where(and(eq(table.occurrence_id, row.occurrence_id), isNotNull(table.effect_contract), notExists(terminal))).all()) {
      if (request.id === ownerVerifierID || deferred.has(request.phase)) continue
      if (request.phase === "global") {
        globalIDs ??= new Set(GlobalBus.deliveryTargets("event", {
          directory: row.directory,
          payload: recordEnvelope({ occurrenceID: row.occurrence_id, type: row.event_type, properties: row.properties }),
        }).filter(target => target.durable).map(target => target.id))
        if (!globalIDs.has(request.id)) deferred.add("global")
        continue
      }
      const key = request.phase === "exact" ? row.event_type : "*"
      if (!durableSubscriptions.has(`${key}\u0000${request.id}`)) deferred.add(request.phase)
    }
  })
  return deferred
}

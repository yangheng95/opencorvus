import { type RuntimeProfileFeatures } from "@/runtime/extension-host"
import { Database, and, eq, isNotNull } from "../storage/db"
import { BusPublicationDeliveryTable } from "./bus.sql"
import { EventJobTable } from "../scheduler/event.sql"
import { type DurableRow, type DurablePhase, ownerVerifierID } from "./outbox-facts"
import { state } from "./bus-subscriptions"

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
    for (const phase of ["exact", "wildcard", "global"] as const) {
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
    for (const request of db.select({ phase: table.phase, id: table.subscriber_id }).from(table)
      .where(and(eq(table.occurrence_id, row.occurrence_id), isNotNull(table.effect_contract))).all()) {
      if (request.phase === "global" || request.id === ownerVerifierID) continue
      const key = request.phase === "exact" ? row.event_type : "*"
      if (!durableSubscriptions.has(`${key}\u0000${request.id}`)) deferred.add(request.phase as DurablePhase)
    }
  })
  return deferred
}

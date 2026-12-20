import type { ProtocolStore } from "@/protocol/store"
import { BusEvent } from "@/bus/bus-event"
import { requireTimelineOrderKeyDomain } from "@/timeline/order"
import { projectConversationTransportEventPayload } from "@/conversation/transport"

export function protocolTaskEvent(event: ReturnType<typeof ProtocolStore.listTaskEventsAfter>[number]) {
  // Schema (protocol/schema.ts) requires `emitted_at` to be a positive int.
  // Reading `time.emitted || time.created || Date.now()` was a rule-1
  // cascading substitute that silently repaired schema-invalid rows — if we ever
  // reach that branch the upstream writer is broken and the right answer
  // is to crash loudly, not to stamp envelopes with a client-local clock.
  const timestamp = event.time.emitted
  if (!(typeof timestamp === "number" && timestamp > 0)) {
    throw new Error(`protocolTaskEvent: event ${event.id} missing time.emitted (schema-invariant violated)`)
  }
  const notify = BusEvent.resolveNotify(event.type, event.payload ?? {})
  const orderKey = typeof event.orderKey === "string" && event.orderKey.length > 0 ? event.orderKey : undefined
  if (!orderKey) throw new Error(`protocolTaskEvent: event ${event.id} (${event.type}) missing orderKey`)
  const source = typeof event.source === "string" && event.source.length > 0 ? event.source : undefined
  if (!source) throw new Error(`protocolTaskEvent: event ${event.id} (${event.type}) missing source`)
  const payload = projectConversationTransportEventPayload(event.type, event.payload || {})
  if (event.type === "agent.execution.lifecycle" || event.type === "session.error") {
    requireTimelineOrderKeyDomain(orderKey, `protocolTaskEvent: event ${event.id} (${event.type}) envelope`, "session")
  }
  return {
    event_id: event.id,
    task_id: event.taskID,
    orderKey,
    source,
    ...(event.sessionID ? { session_id: event.sessionID } : {}),
    ...(event.correlationID ? { correlation_id: event.correlationID } : {}),
    ...(event.causationID ? { causation_id: event.causationID } : {}),
    type: event.type.replace("engine.", ""),
    emittedAt: timestamp,
    timestamp,
    sequence: event.sequence,
    ...(event.liveSequence !== undefined ? { live_sequence: event.liveSequence } : {}),
    ...(event.liveEpoch !== undefined ? { live_epoch: event.liveEpoch } : {}),
    summary: event.summary,
    payload,
    ...(notify ? { notify } : {}),
  }
}

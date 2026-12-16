import z from "zod"
import { BusEvent } from "@/bus/bus-event"
import { ProtocolStore, type EventInput } from "@/protocol/store"

type Meta = {
  kind?: "event" | "command" | "reply"
  /** Originating Session for events that do not name one themselves. */
  sessionID?: string
  source?: string
  target?: string
  correlationID?: string
  causationID?: string
  emittedAt?: number
}

function text(input: Record<string, unknown>, key: string) {
  const value = input[key]
  return typeof value === "string" && value ? value : undefined
}

export namespace EngineProtocol {
  function eventInput<Definition extends BusEvent.Definition>(
    def: Definition,
    properties: z.output<Definition["properties"]>,
    meta: Meta = {},
  ) {
    const data = structuredClone(BusEvent.parseProperties(def, properties)) as Record<string, unknown>
    // Move validated identities to the envelope once. Transport metadata may
    // describe the caller, which can belong to a different Task.
    const taskID = text(data, "taskID")
    if (!taskID) throw new Error(`protocol event ${def.type} is missing taskID`)
    const sessionID = text(data, "sessionID")
    if (sessionID && meta.sessionID && sessionID !== meta.sessionID) {
      throw new Error(`protocol event ${def.type} Session ${sessionID} conflicts with origin ${meta.sessionID}`)
    }
    const interactionID = text(data, "interactionID")
    delete data.taskID
    delete data.sessionID
    delete data.interactionID
    return {
      kind: meta.kind ?? "event",
      type: def.type,
      aggregate: "task",
      aggregate_id: taskID,
      task_id: null,
      session_id: sessionID ?? meta.sessionID ?? null,
      interaction_id: interactionID ?? null,
      stream_id: null,
      source: meta.source ?? "assistant",
      target: meta.target ?? null,
      correlation_id: meta.correlationID ?? null,
      causation_id: meta.causationID ?? null,
      reply_to: null,
      emitted_at: meta.emittedAt ?? Date.now(),
      payload: data,
    } satisfies EventInput
  }

  export async function emit<Definition extends BusEvent.Definition>(
    def: Definition,
    properties: z.output<Definition["properties"]>,
    meta: Meta = {},
  ) {
    return ProtocolStore.appendEvent(eventInput(def, properties, meta))
  }

  export function emitInTransaction<Definition extends BusEvent.Definition>(
    def: Definition,
    properties: z.output<Definition["properties"]>,
    meta: Meta = {},
  ) {
    return ProtocolStore.appendEventInTransaction(eventInput(def, properties, meta))
  }
}

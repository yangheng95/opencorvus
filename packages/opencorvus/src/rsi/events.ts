import { BusEvent } from "@/bus/bus-event"
import { GlobalBus } from "@/bus/global"
import {
  RsiAuditLogItemSchema,
  RsiGenomeEvolvedEventSchema,
  type RsiAuditLogItem,
  type RsiGenomeEvolvedEvent,
} from "./types"

export const RsiEvents = {
  GenomeEvolved: BusEvent.define("rsi.genome.evolved", RsiGenomeEvolvedEventSchema),
  AuditRecorded: BusEvent.define("rsi.audit.recorded", RsiAuditLogItemSchema),
} as const

export function emitRsiGenomeEvolved(event: RsiGenomeEvolvedEvent): void {
  const properties = RsiGenomeEvolvedEventSchema.parse(event)
  void GlobalBus.emit("event", {
    directory: "global",
    payload: {
      type: RsiEvents.GenomeEvolved.type,
      properties,
    },
  })
}

export function emitRsiAuditRecorded(entry: RsiAuditLogItem): void {
  const properties = RsiAuditLogItemSchema.parse(entry)
  void GlobalBus.emit("event", {
    directory: "global",
    payload: {
      type: RsiEvents.AuditRecorded.type,
      properties,
    },
  })
}

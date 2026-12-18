import { BusEvent } from "@/bus/bus-event"
import { GlobalBus } from "@/bus/global"
import z from "zod"

export const RsiChanged = BusEvent.define(
  "rsi.changed",
  z.strictObject({ seq: z.number().int().positive(), scopeKey: z.string() }),
)

export function wakeRsiReaders(seq: number, scopeKey: string) {
  GlobalBus.emit("event", { directory: "global", payload: { type: RsiChanged.type, properties: { seq, scopeKey } } })
}

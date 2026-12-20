import { randomUUID } from "node:crypto"
import { Identifier } from "@/id/id"

export function manualApiFireID(id: string, requestID: string = randomUUID()): string {
  return Identifier.deterministic("automation", `automation-manual-api-fire-v1\0${id}\0${requestID}`)
}

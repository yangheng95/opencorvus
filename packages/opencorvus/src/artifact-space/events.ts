import z from "zod"
import { BusEvent } from "@/bus/bus-event"
import { GlobalBus } from "@/bus/global"
import { Database } from "@/storage/db"

export const ArtifactSpaceChanged = BusEvent.define(
  "artifact-space.changed",
  z.object({
    projectID: z.string().min(1),
    directory: z.string().min(1),
    entryID: z.string().min(1).optional(),
    action: z.enum(["upserted", "removed", "pinned"]),
    sequence: z.number(),
  }),
)

export function emitArtifactSpaceChangedAfterCommit(input: {
  projectID: string
  directory: string
  entryID?: string
  action: "upserted" | "removed" | "pinned"
}): void {
  const payload = {
    type: ArtifactSpaceChanged.type,
    properties: {
      projectID: input.projectID,
      directory: input.directory,
      ...(input.entryID ? { entryID: input.entryID } : {}),
      action: input.action,
      sequence: Date.now(),
    },
  }
  const emit = () => {
    GlobalBus.emit("event", {
      directory: input.directory,
      payload,
    })
  }
  if (Database.hasActiveTransaction()) {
    Database.effect(emit)
    return
  }
  emit()
}

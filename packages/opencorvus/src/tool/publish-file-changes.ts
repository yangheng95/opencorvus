import type { z } from "zod"
import { Bus } from "../bus"
import { File } from "../file"
import { FileWatcher } from "../file/watcher"
import type { executionProcessAuthority } from "./execution-files"

type Update = z.output<typeof FileWatcher.Event.Updated.properties>
export type CommittedFileChange = Pick<Update, "file" | "event">

export async function publishFileChanges(
  processAuthority: ReturnType<typeof executionProcessAuthority>,
  changes: readonly CommittedFileChange[],
) {
  // Keep the batch's edits ahead of watcher notifications, including both sides of moves.
  const updates: Update[] = []
  for (const { file, event } of changes) {
    const update: Update = { file, event }
    if (event !== "unlink") {
      const edit = Bus.publish(File.Event.Edited, { file, processAuthority })
      await edit
      if (processAuthority.kind === "host") update.hostEditOccurrenceID = edit.occurrenceID
    }
    updates.push(update)
  }
  for (const update of updates) await Bus.publish(FileWatcher.Event.Updated, update)
}

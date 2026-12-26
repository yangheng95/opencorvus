import { Database, sql } from "@/storage/db"
import { BackgroundProcessRegistry } from "@/shell/background-registry"
import { BrowserPreviewToolID } from "@/tool/browser-preview-tool-ids"
import { BROWSER_PREVIEW_TARGET_KIND } from "@/browser-preview/persist.schema"
import { sessionBelongsToTask } from "@/engine/task-session-lineage"
import { isLoopbackHost } from "@/browser/network-policy"

// Only a completed preview startup can bind the selected target to a
// supervisor occurrence. A saved URL alone is navigation history.
export function livePreviewOrigins(taskID: string): ReadonlySet<string> | undefined {
  if (BackgroundProcessRegistry.runningSessionIDs().next().done) return
  const receipt = Database.use(db => db.get<{
    sessionID: string; processID: string; pid: number | null; url: string; endedAt: number
  }>(sql`
    WITH selected AS (
      SELECT id, json_extract(payload,'$.url') url FROM engine_artifact
      WHERE task_id=${taskID} AND kind=${BROWSER_PREVIEW_TARGET_KIND}
      ORDER BY time_updated DESC, time_created DESC, id DESC LIMIT 1
    )
    SELECT m.session_id sessionID, json_extract(o.data,'$.metadata.process_id') processID,
      json_extract(o.data,'$.metadata.pid') pid, s.url, json_extract(o.data,'$.time.end') endedAt
    FROM selected s JOIN tool_part_outcome o ON json_extract(o.data,'$.metadata.targetID')=s.id
    JOIN tool_part_request r ON r.id=o.request_part_id JOIN message m ON m.id=r.message_id
    WHERE json_extract(r.data,'$.tool')=${BrowserPreviewToolID}
      AND json_extract(o.data,'$.outcome')='completed'
      AND json_extract(o.data,'$.metadata.targetStatus')='ready'
      AND json_extract(o.data,'$.metadata.targetUrl')=s.url
      AND EXISTS (SELECT 1 FROM json_each(o.data,'$.metadata.startupTargets') WHERE value=s.id)
    ORDER BY o.time_created DESC, o.rowid DESC LIMIT 1`))
  if (!receipt?.processID || !URL.canParse(receipt.url)) return
  if (!sessionBelongsToTask(receipt.sessionID, taskID)) return
  const process = BackgroundProcessRegistry.find(receipt.sessionID, receipt.processID)
  if (!process || process.status !== "running" || process.stopping || process.id !== receipt.processID ||
      process.pid !== receipt.pid || process.startedAt > receipt.endedAt) return
  const url = new URL(receipt.url)
  if ((url.protocol === "http:" || url.protocol === "https:") && isLoopbackHost(url.hostname))
    return new Set([url.origin.toLowerCase()])
}

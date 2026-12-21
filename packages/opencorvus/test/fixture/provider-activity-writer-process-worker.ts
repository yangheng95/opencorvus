import "../../src/application/composition"
import { Instance } from "@/project/instance"
import { Session } from "@/session"
import { recordProviderActivityEvent } from "@/session/provider-activity-facts"
import { Database } from "@/storage/db"

const [projectDirectory, sessionID, assistantMessageID, activityID] = process.argv.slice(2)
if (!projectDirectory || !sessionID || !assistantMessageID || !activityID) {
  throw new Error("Provider activity writer worker requires project, Session, Message and activity IDs")
}

async function run() {
  return Instance.provide({
    directory: projectDirectory,
    fn: async () => {
      await Session.get(sessionID)
      if (!process.send) throw new Error("Provider writer requires a parent process channel")
      const start = Promise.withResolvers<unknown>()
      process.once("message", start.resolve)
      process.send("ready")
      if ((await start.promise) !== "start") throw new Error("Expected writer start")
      process.send("attempting")
      const now = Date.now()
      recordProviderActivityEvent(assistantMessageID, {
        type: "started",
        id: activityID,
        ts: now,
        sessionID,
        provider: "provider-activity-cross-process",
        model: "writer-reservation",
      })
      recordProviderActivityEvent(assistantMessageID, {
        type: "terminal",
        id: activityID,
        ts: now + 1,
        outcome: "done",
      })
      return { activityID }
    },
  })
}

try {
  const result = await run()
  await Instance.disposeAll()
  Database.close()
  process.disconnect()
  console.log(JSON.stringify(result))
} catch (error) {
  console.error(error instanceof Error ? (error.stack ?? error.message) : String(error))
  process.exit(1)
}

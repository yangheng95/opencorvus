/** Observe one real operator dispatch through the production Mission routes. */
import { Server } from "@/server/server"
import { MissionRecord } from "@/mission/projection"
import { MissionStatusSnapshot } from "@/status/task-status-snapshot"
import { Instance } from "@/project/instance"
import { Session } from "@/session"
import { Database } from "@/storage/db"
import { Log } from "@/util/log"
import {
  MISSION_E2E_CANCEL_SETTLE_TIMEOUT_MS,
  MISSION_E2E_INACTIVITY_TIMEOUT_MS,
  observeMissionParts,
  type MissionPartRow,
} from "./mission-e2e-inactivity"

await Log.init({ print: false })

function requiredEnv(name: string): string {
  const value = process.env[name]?.trim()
  if (!value) {
    throw new Error(`${name} is required`)
  }
  return value
}

const PROJECT = requiredEnv("MISSION_PROJECT_DIR")
const PROMPT =
  "Read site-prd.md and report the objective, a numbered three-to-five-phase acceptance roadmap, constraints, scope and handoff. This is an intake-only request."
const stamp = (text: string) => new Date().toISOString() + " " + text

async function route(path: string, body?: object) {
  const response = await Server.App().request(path, {
    method: body ? "POST" : "GET",
    headers: {
      "x-opencorvus-directory": PROJECT,
      "content-type": "application/json",
      "x-opencorvus-request-id": crypto.randomUUID(),
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(MISSION_E2E_CANCEL_SETTLE_TIMEOUT_MS),
  })
  if (!response.ok) throw new Error(path + " failed with HTTP " + response.status)
  return response.json()
}

try {
  await Instance.provide({
    directory: PROJECT,
    fn: async () => {
      const draft = MissionRecord.parse(
        await route("/mission/draft", {
          title: "Intake smoke check",
          request: PROMPT,
          productPillar: "work",
          expertSquadIDs: ["base"],
        }),
      )
      if (draft.pendingPrompt?.text !== PROMPT) throw new Error("Incorrect persisted Mission draft")
      const base = "/mission/" + encodeURIComponent(draft.missionID)
      const wake = await route(base + "/dispatch", { requestID: crypto.randomUUID() })
      if (wake.sessionID !== draft.sessionID || wake.missionID !== draft.missionID || wake.created !== false)
        throw new Error("Dispatch did not consume the exact Mission draft")
      const seen = new Map<string, string>()
      let deadline = Date.now() + MISSION_E2E_INACTIVITY_TIMEOUT_MS
      while (Date.now() < deadline) {
        const messages = await Session.messages({ sessionID: draft.sessionID })
        const rows: MissionPartRow[] = messages.flatMap(({ parts }) =>
          parts.map((part) => ({
            id: part.id,
            t: part.type,
            tool: part.type === "tool" ? part.tool : null,
            st: part.type === "tool" ? part.state.status : null,
            title: part.type === "tool" && part.state.status === "completed" ? part.state.title : null,
            text: part.type === "text" ? part.text : null,
            time_updated: null,
          })),
        )
        if (observeMissionParts({ rows, seen, prompt: PROMPT, emit: console.log, stamp }))
          deadline = Date.now() + MISSION_E2E_INACTIVITY_TIMEOUT_MS
        const status = MissionStatusSnapshot.parse(await route(base + "/status"))
        if (status.sessionID !== draft.sessionID || status.missionID !== draft.missionID || status.tasks.length)
          throw new Error("Unexpected intake scope or ownership")
        const accepted = messages.find(
          ({ info, parts }) => info.role === "user" && parts.some((p) => p.type === "text" && p.text === PROMPT),
        )
        const reply = messages.findLast(
          ({ info }) => info.role === "assistant" && info.acceptedInputMessageIDs?.includes(accepted?.info.id ?? ""),
        )
        if (reply?.info.role === "assistant" && reply.info.error) throw new Error("Mission assistant failed")
        if (
          status.status === "inactive" &&
          reply?.info.role === "assistant" &&
          reply.info.time.completed &&
          reply.parts.some((p) => p.type === "text" && p.text.trim())
        ) {
          console.log(
            JSON.stringify({ missionID: draft.missionID, sessionID: draft.sessionID, replyID: reply.info.id }),
          )
          return
        }
        await Bun.sleep(500)
      }
      await route(base + "/abort", { surface: "api", reason: "Mission intake inactivity timeout" })
      throw new Error("Mission intake inactivity timeout")
    },
  })
} finally {
  await Instance.disposeAll()
  Database.close()
}

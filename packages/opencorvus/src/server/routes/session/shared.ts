import { HTTPException } from "hono/http-exception"
import z from "zod"
import { Session } from "@/session"
import { EngineService } from "@/task-api"
import { Log } from "@/util/log"
import { namedErrorResponse } from "@/server/error"
import { NotFoundError } from "@/storage/db"
import { rightSidebarConversationSelectedTaskID } from "@/chat/session"
import { WorkerTurnDescriptor } from "@/agent/worker-turn-descriptor"
import { Identifier } from "@/id/id"

export type CompactionRequestOutcome =
  | { status: 200; body: boolean }
  | { status: 409 | 502; body: Record<string, unknown> }

export type PendingCompactionRequest = {
  sessionID: string
  controlID: string
  fingerprint: string
  promise: Promise<CompactionRequestOutcome>
}

const MAX_COMPACTION_REQUEST_ID_LENGTH = 200

export const CompactionRequestHeaderSchema = z.object({
  "x-opencorvus-compaction-request": z
    .string()
    .optional()
    .meta({
      description:
        "Optional client-generated single nonblank compaction request identifier (max 200 characters, no commas). On summarize, replays or joins the exact compaction occurrence and returns 400 when reused with different parameters. On abort, targets that compaction control and takes precedence over expectedControlID.",
    }),
})

export function readCompactionRequestHeader(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined
  const trimmed = raw.trim()
  if (!trimmed) {
    throw new HTTPException(400, { message: "x-opencorvus-compaction-request header must not be blank" })
  }
  if (trimmed.includes(",")) {
    throw new HTTPException(400, {
      message: "x-opencorvus-compaction-request header must be a single identifier without commas",
    })
  }
  if (trimmed.length > MAX_COMPACTION_REQUEST_ID_LENGTH) {
    throw new HTTPException(400, {
      message: `x-opencorvus-compaction-request header must be at most ${MAX_COMPACTION_REQUEST_ID_LENGTH} characters`,
    })
  }
  return trimmed
}

export function compactionRequestKey(sessionID: string, requestID: string): string {
  return `${sessionID}\0${requestID}`
}

export function compactionRequestControlID(sessionID: string, requestID: string): string {
  return Identifier.deterministic("session_control", JSON.stringify(["public_summarize", sessionID, requestID]))
}

// Live summarize requests are scoped per (sessionID, requestID) and bound to a
// deterministic SessionControl ID so retries join or replay without re-billing
// and unrelated sessions/projects never collide.
export const compactionRequests = new Map<string, PendingCompactionRequest>()

export const log = Log.create({ service: "server" })

export const MissionSessionAuthorityConflict = namedErrorResponse(
  "Mission execution and lifecycle are owned by the canonical Mission API",
  "MissionSessionAuthorityError",
)

export function projectedWorkerPublicPromptRejection(sessionID: string): string | undefined {
  const workerTurn = WorkerTurnDescriptor.latestForSession(sessionID)
  if (!workerTurn) return
  return (
    `Session ${sessionID} is a projected worker for task ${workerTurn.payload.lifecycle.taskID}. ` +
    "Use the task-scoped operator-steer route so guidance remains durable across process restart."
  )
}

export async function validatedRightSidebarConversationTaskID(session: Session.Info): Promise<string | undefined> {
  const taskID = rightSidebarConversationSelectedTaskID(session)
  if (!taskID) return undefined
  let task: Awaited<ReturnType<typeof EngineService.getTask>>
  try {
    task = await EngineService.getTask(taskID)
  } catch (error) {
    if (error instanceof NotFoundError) return undefined
    throw error
  }
  if (task.projectID !== session.projectID || task.directory !== session.directory) {
    throw new NotFoundError({ message: `Task not found: ${taskID}` })
  }
  return taskID
}

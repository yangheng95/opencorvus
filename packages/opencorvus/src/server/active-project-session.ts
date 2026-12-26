import { HTTPException } from "hono/http-exception"
import { Identifier } from "@/id/id"
import { Instance } from "@/project/instance"
import { Session } from "@/session"

const SessionIDSchema = Identifier.schema("session")

export function assertValidSessionIDParam(sessionID: string): string {
  const parsed = SessionIDSchema.safeParse(sessionID)
  if (!parsed.success) {
    throw new HTTPException(400, {
      message: `Invalid sessionID: ${parsed.error.issues[0]?.message ?? "must be a valid session identifier"}`,
    })
  }
  return parsed.data
}

export async function getActiveProjectSession(sessionID: string): Promise<Session.Info> {
  assertValidSessionIDParam(sessionID)
  return Session.assertLineageInProject({ sessionID, projectID: Instance.project.id })
}

export async function assertActiveProjectSession(sessionID: string): Promise<Session.Info> {
  return getActiveProjectSession(sessionID)
}

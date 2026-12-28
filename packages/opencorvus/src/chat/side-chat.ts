import { Session } from "@/session"
import { MessageTable, SessionTable } from "@/session/session.sql"
import { sessionNotDeletedSql } from "@/session/retention-read"
import { Database, and, eq, inArray, isNull, desc, sql } from "@/storage/db"
import { Instance } from "@/project/instance"
import { sideChatIdentity, sideChatInstructions } from "./side-chat-identity"

function survivingInheritedCount(sessionID: string, inheritedMessageIDs: readonly string[]): number {
  if (inheritedMessageIDs.length === 0) return 0
  return Database.use((db) => {
    const row = db
      .select({ count: sql<number>`count(*)` })
      .from(MessageTable)
      .where(and(eq(MessageTable.session_id, sessionID), inArray(MessageTable.id, [...inheritedMessageIDs])))
      .get()
    return Number(row?.count ?? 0)
  })
}

export async function sideChatSystem(sessionID?: string): Promise<string[]> {
  if (!sessionID) return []
  const identity = sideChatIdentity((await Session.get(sessionID)).metadata)
  if (!identity) return []
  return [sideChatInstructions(identity, survivingInheritedCount(sessionID, identity.inheritedMessageIDs))]
}

export async function listSideChats(sourceSessionID: string): Promise<Session.Info[]> {
  await Session.getInProject({ sessionID: sourceSessionID, projectID: Instance.project.id })
  const rows = Database.use((db) =>
    db
      .select()
      .from(SessionTable)
      .where(
        and(
          eq(SessionTable.project_id, Instance.project.id),
          isNull(SessionTable.time_archived),
          sessionNotDeletedSql(SessionTable.id),
          sql`json_extract(${SessionTable.metadata}, '$.sideChat.sourceSessionID') = ${sourceSessionID}`,
        ),
      )
      .orderBy(desc(SessionTable.time_created))
      .all(),
  )
  return rows.map(Session.fromRow)
}

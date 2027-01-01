import { Session } from "."
import type { Message } from "./message"
import { MessageStore } from "./message-store"
import { attachmentIndexText } from "./attachment-index"
import { deriveFileTitle, deriveTitle } from "@/title/derive"
import { UserInputProvenance } from "@/memory/user-input-provenance"
import { Database, NotFoundError, eq } from "@/storage/db"
import { SessionTable } from "./session.sql"
import {
  isRightSidebarConversationSession,
  rightSidebarConversationDefaultTitle,
  rightSidebarConversationExperience,
} from "@/chat/identity"

export const MISSION_CONTROL_DEFAULT_TITLE = "Mission Control"

function isRightSidebarConversation(session: Session.Info): boolean {
  const experience = rightSidebarConversationExperience(session)
  return (
    isRightSidebarConversationSession(session) &&
    experience !== undefined &&
    session.title === rightSidebarConversationDefaultTitle(experience)
  )
}

function isMissionControl(session: Session.Info): boolean {
  return session.kind === "mission" && session.title === MISSION_CONTROL_DEFAULT_TITLE
}

function openingTitle(parts: Message.Part[], extra: Message.User["extra"]): string | undefined {
  // The parts of a slash command contain the expanded template, shared by all invocations.
  const input = UserInputProvenance.read(extra)
  if (input?.surface === "session.command") return deriveTitle(input.literalText)
  const text = parts.find(
    (part): part is Message.TextPart =>
      part.type === "text" && part.kind !== "context" && Boolean(part.text.trim()),
  )
  if (text) return deriveTitle(text.text)
  for (const part of parts) {
    if (part.type !== "file" || !part.filename || !attachmentIndexText(part)) continue
    const title = deriveFileTitle(part.filename)
    if (title) return title
  }
}

/** The authorized objective and its initial conversation title commit together. */
export function setSessionTitleFromGoalInTransaction(input: { sessionID: string; objective: string }) {
  Database.requireActiveTransaction("setSessionTitleFromGoalInTransaction")
  const row = Database.use((db) => db.select().from(SessionTable).where(eq(SessionTable.id, input.sessionID)).get())
  if (!row) throw new NotFoundError({ message: `Session not found: ${input.sessionID}` })
  const session = Session.fromRow(row)
  if (!isRightSidebarConversation(session) && !isMissionControl(session) && !Session.isDefaultTitle(session.title))
    return
  return Session.setTitleInTransaction({
    sessionID: session.id,
    title: deriveTitle(input.objective),
    expectedTitle: session.title,
  })
}

export function setSessionTitleFromFirstUserMessage(input: {
  sessionID: string
  messageID: string
  parts: Message.Part[]
  extra?: Message.User["extra"]
}): Session.Info | undefined {
  const title = openingTitle(input.parts, input.extra)
  if (!title) return undefined

  const session = Database.use(db => Session.readLiveInTransaction(db, input))
  if (!isRightSidebarConversation(session) && !isMissionControl(session)) return undefined

  if (MessageStore.firstHumanInputID(input.sessionID) !== input.messageID) return undefined

  return Database.immediateTransaction(() =>
    Session.setTitleInTransaction({ sessionID: input.sessionID, title, expectedTitle: session.title }),
  )
}

import { SessionWake } from "@/session/wake"
import { Tool } from "../tool"
import { Question } from "@/question"
import { Message } from "@/session/message"
import { Session } from "@/session"
import { MessageStore } from "@/session/message-store"
import { AttachmentStore } from "@/storage/attachment-store"
import { PanelCreationFact } from "@/engine/panel-creation-fact"
import { Identifier } from "@/id/id"
import { SessionControl } from "@/session/control"
import { isDeepStrictEqual } from "node:util"
import { publishConversationHandoff } from "@/chat/handoff"

export const handoffState: {
  missionWakeForTest: typeof SessionWake.wakeWithReceipt | undefined
} = {
  missionWakeForTest: undefined,
}

export async function requestConversationHandoff(
  ctx: Pick<Tool.Context, "sessionID" | "messageID" | "callID" | "abort">,
  target: "Mission" | "Work",
  reason: string,
) {
  const decision = await Question.askAndFormat({
    sessionID: ctx.sessionID,
    signal: ctx.abort,
    tool: ctx.callID ? { messageID: ctx.messageID, callID: ctx.callID } : undefined,
    questions: [
      {
        header: target,
        question: reason,
        options: [
          { value: "yes", label: "Yes", description: `Start ${target} with the complete request.` },
          { value: "no", label: "No", description: "Keep this request in the current conversation." },
        ],
        multiple: false,
        custom: false,
      },
    ],
  })
  if (decision.status === "answered" && decision.answers[0]?.[0] === "yes") return
  const name = target.toLowerCase()
  if (decision.status === "expired") {
    return {
      title: `${target} decision expired`,
      output: JSON.stringify({
        kind: `${name}_question_expired`,
        question_id: decision.requestID,
        time_expires: decision.timeExpires,
        time_resolved: decision.timeResolved,
        message: `${target} recommendation expired without an operator decision. Keep working in this conversation.`,
      }),
      metadata: { interaction_status: "expired" },
    }
  }
  const dismissed = decision.status === "rejected"
  return {
    title: `${target} ${dismissed ? "dismissed" : "declined"}`,
    output: JSON.stringify({
      kind: `${name}_declined`,
      message: dismissed ? decision.output : `${target} recommendation declined. Keep working in this conversation.`,
    }),
    metadata: {},
  }
}

type HandoffFile = Pick<Message.FilePart, "type" | "url" | "mime" | "filename" | "presentation">

export async function handoffFiles(input: { callerSession: Session.Info; callerMessageID: string }) {
  const message = await MessageStore.get({ sessionID: input.callerSession.id, messageID: input.callerMessageID })
  if (message.info.role !== "user") {
    throw new Error(`Panel handoff requires a user Message: ${input.callerMessageID}`)
  }
  const files: HandoffFile[] = []
  for (const part of message.parts) {
    if (part.type !== "file") continue
    const ref = await AttachmentStore.requireReference({
      projectID: input.callerSession.projectID,
      url: part.url,
      mime: part.mime,
    })
    files.push({
      type: "file",
      mime: ref.mime,
      url: ref.url,
      filename: part.filename ?? ref.filename,
      presentation: part.presentation,
    })
  }
  return files
}

export async function wakePanelWork(input: {
  callerSession: Session.Info
  creation: PanelCreationFact
  prompt: string
  author: string
  files: HandoffFile[]
}) {
  const { callerSession, creation, prompt, author, files } = input
  const sessionID = creation.target_id
  const callerMessageID = creation.caller_user_message_id
  const key = `panel.wake_work\0${creation.tool_part_id}`
  const messageID = Identifier.deterministic("message", `${key}\0message`)
  const controlID = Identifier.deterministic("session_control", `${key}\0control`)
  const reason = {
    source: "conversation.handoff",
    callerSessionID: callerSession.id,
    callerMessageID,
    targetExperience: "work",
  } as const
  const receipt = await SessionWake.wakeWithReceipt({
    sessionID,
    messageID,
    textPartID: Identifier.deterministic("part", `${key}\0text`),
    controlID,
    prompt,
    author,
    agent: "work",
    surface: "right-sidebar",
    parts: files,
    reason,
    preflightBundle: () => {
      // The original input and its consumed control commit together. Reuse the
      // entire occurrence even if a retry has materialized new file Part IDs.
      const owner = Session.messageOccurrenceSessionID(messageID)
      const control = SessionControl.get(controlID)
      if (!owner && !control) return
      if (
        owner !== sessionID ||
        control?.sessionID !== sessionID ||
        control.kind !== "wake_reason" ||
        control.status !== "consumed" ||
        !isDeepStrictEqual(control.payload, { messageID, wake_reason: reason })
      ) {
        throw new Error(`Work handoff ${creation.tool_part_id} conflicts with the persisted wake`)
      }
      throw new SessionWake.PersistedWakeReplay(sessionID, messageID)
    },
  })
  await receipt.activation
  await publishConversationHandoff({ targetSession: await Session.get(sessionID), callerSession, callerMessageID })
  return {
    title: "Work started",
    output: JSON.stringify({
      kind: "work_wake",
      session_id: sessionID,
      message: `Work accepted: \`${sessionID}\``,
    }),
    metadata: { truncated: false },
  }
}

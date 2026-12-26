import crypto from "node:crypto"
import { joinServerBaseUrl } from "@opencorvus-ai/transport-protocol"
import { Flag } from "../../flag/flag"
import { AttachmentStore } from "../../storage/attachment-store"
import {
  SESSION_SNAPSHOT_SCHEMA_VERSION,
  collectSnapshotAttachmentReferences,
  type SessionSnapshotAttachment,
} from "../../session/snapshot-transfer"
import { runRequest } from "../cmd/run-client"
import { Identifier } from "../../id/id"
import { local, participantLabel } from "../interactive/i18n"
import { saveResult } from "../output/result"
import type { Target } from "./target"

async function exportSnapshotAttachments(
  target: Target,
  messages: Parameters<typeof collectSnapshotAttachmentReferences>[0],
  signal?: AbortSignal,
): Promise<SessionSnapshotAttachment[]> {
  const references = collectSnapshotAttachmentReferences(messages)
  if (references.length === 0) return []
  const attachments: SessionSnapshotAttachment[] = []
  for (const ref of references) {
    if (!target.remote) {
      const { reference, bytes } = await AttachmentStore.readVerifiedReference({
        projectID: ref.projectID,
        url: ref.url,
        signal,
      })
      attachments.push({
        url: reference.url,
        mime: reference.mime,
        size: reference.size,
        sha: reference.sha,
        ...(reference.filename ?? ref.filename ? { filename: reference.filename ?? ref.filename } : {}),
        base64: bytes.toString("base64"),
      })
      continue
    }
    if (!target.host) {
      throw new Error(`Cannot export remote attachment without host URL: ${ref.url}`)
    }
    const headers: Record<string, string> = {
      "x-opencorvus-directory": encodeURIComponent(target.directory),
    }
    if (Flag.OPENCORVUS_SERVER_PASSWORD) {
      const username = Flag.OPENCORVUS_SERVER_USERNAME ?? "opencorvus"
      headers.authorization = `Basic ${Buffer.from(`${username}:${Flag.OPENCORVUS_SERVER_PASSWORD}`).toString("base64")}`
    }
    const response = await fetch(joinServerBaseUrl(target.host, ref.url).href, { headers, signal })
    if (!response.ok) {
      throw new Error(`Failed to export referenced attachment ${ref.url}: HTTP ${response.status}`)
    }
    const bytes = Buffer.from(await response.arrayBuffer())
    const sha = crypto.createHash("sha256").update(bytes).digest("hex")
    if (!ref.name.startsWith(`${sha}.`)) {
      throw new Error(`Exported attachment bytes failed content digest check: ${ref.url}`)
    }
    attachments.push({
      url: ref.url,
      mime: ref.mime,
      size: bytes.byteLength,
      sha,
      ...(ref.filename ? { filename: ref.filename } : {}),
      base64: bytes.toString("base64"),
    })
  }
  return attachments
}

export async function exportSession(
  target: Target,
  sessionID: string,
  format: "json" | "md" | "text",
  path?: string,
  signal?: AbortSignal,
) {
  if (!Identifier.schema("session").safeParse(sessionID).success)
    throw new Error(local("Invalid canonical session identifier", "会话标识格式无效"))
  const { session } = target.sdk
  const [info, messages] = await Promise.all([
    runRequest("session.get", session.get({ sessionID }, { signal })),
    runRequest("session.messages", session.messages({ sessionID }, { signal })),
  ]).catch((error) => {
    if (error.data?.statusCode === 404) throw new Error(local("Session not found: ", "未找到会话 ") + sessionID)
    throw error
  })
  const md = format === "md"
  const jsonPayload =
    format === "json"
      ? await (async () => {
          const attachments = await exportSnapshotAttachments(target, messages as Parameters<typeof collectSnapshotAttachmentReferences>[0], signal)
          return {
            schemaVersion: SESSION_SNAPSHOT_SCHEMA_VERSION,
            info,
            messages,
            ...(attachments.length > 0 ? { attachments } : {}),
          }
        })()
      : undefined
  const text =
    (format === "json"
      ? JSON.stringify(jsonPayload, null, 2)
      : [
          (md ? "# " : "") + info.title,
          ...messages.map((row) =>
            [
              (md ? "## " : "") + participantLabel(row.info),
              ...row.parts.flatMap((part) => {
                if (part.type === "text") return [part.text]
                if (part.type === "file") return [part.filename ?? part.mime]
                if (part.type === "tool" && part.state.status === "completed")
                  return [part.tool + " · " + part.state.output]
                if (part.type === "tool" && part.state.status === "error")
                  return [part.tool + " · " + part.state.failure.message]
                return []
              }),
            ].join("\n\n"),
          ),
        ].join("\n\n")) + "\n"
  if (path) await saveResult(path, text, signal)
  return text
}

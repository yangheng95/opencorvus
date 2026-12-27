import crypto from "node:crypto"
import { InteractiveArtifactRecord } from "@/interactive-artifact/schema"
import { AttachmentStore } from "../../storage/attachment-store"
import {
  SESSION_SNAPSHOT_SCHEMA_VERSION,
  collectSnapshotAttachmentReferences,
  assertSnapshotReference,
  type SessionSnapshotAttachment,
} from "../../session/snapshot-transfer"
import { runRequest } from "../cmd/run-client"
import { Identifier } from "../../id/id"
import { local, participantLabel } from "../interactive/i18n"
import { saveResult } from "../output/result"
import type { Target } from "./target"

async function readRemoteAttachment(target: Target, projectID: string, name: string, url: string, signal?: AbortSignal) {
  const location = { projectID, name }
  const options = { signal, redirect: "error" } as const
  const reference = await runRequest("attachment.reference", target.sdk.attachment.reference(location, options))
  if (reference.url !== url) throw new Error(`Attachment reference does not match requested URL: ${url}`)
  const content = await runRequest("attachment.get", target.sdk.attachment.get(location, { ...options, parseAs: "blob" }))
  const bytes = Buffer.from(await content.arrayBuffer())
  if (reference.size !== bytes.length || reference.sha !== crypto.createHash("sha256").update(bytes).digest("hex"))
    throw new Error(`Exported attachment bytes failed integrity check: ${url}`)
  return { reference, bytes }
}

async function exportSnapshotAttachments(
  target: Target,
  messages: Parameters<typeof collectSnapshotAttachmentReferences>[0],
  projectID: string,
  artifacts: InteractiveArtifactRecord[],
  signal?: AbortSignal,
): Promise<SessionSnapshotAttachment[]> {
  const references = collectSnapshotAttachmentReferences(messages, projectID, artifacts)
  if (references.length === 0) return []
  const attachments: SessionSnapshotAttachment[] = []
  for (const ref of references) {
    const { reference, bytes } = target.remote
      ? await readRemoteAttachment(target, projectID, ref.name, ref.url, signal)
      : await AttachmentStore.readVerifiedReference({ projectID, mime: ref.mime, url: ref.url, signal })
    assertSnapshotReference(ref, reference)
    const filename = reference.filename ?? ref.filename
    attachments.push({
      url: reference.url,
      mime: reference.mime,
      size: reference.size,
      sha: reference.sha,
      ...(filename ? { filename } : {}),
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
  if (format !== "json" && format !== "md" && format !== "text") {
    throw new TypeError(local("Invalid export format: must be json, text, or md", "导出格式无效：必须为 json、text 或 md"))
  }
  if (!Identifier.schema("session").safeParse(sessionID).success)
    throw new Error(local("Invalid canonical session identifier", "会话标识格式无效"))
  const { session } = target.sdk
  const [info, messages] = await Promise.all([
    runRequest("session.get", session.get({ sessionID }, { signal })),
    runRequest("session.messages", session.messages({ sessionID }, { signal })),
  ]).catch((error) => {
    if (error && typeof error === "object" && "data" in error && (error as { data?: { statusCode?: unknown } }).data?.statusCode === 404) {
      const structured = error as { name?: unknown; data: Record<string, unknown> }
      throw {
        ...structured,
        name: typeof structured.name === "string" && structured.name ? structured.name : "NotFoundError",
        data: {
          ...structured.data,
          message: local("Session not found: ", "未找到会话 ") + sessionID,
        },
      }
    }
    throw error
  })
  const md = format === "md"
  const jsonPayload =
    format === "json"
      ? await (async () => {
          const snapshot = messages as Parameters<typeof collectSnapshotAttachmentReferences>[0]
          const artifacts: InteractiveArtifactRecord[] = []
          const seenArtifacts = new Set<string>()
          for (const { parts } of snapshot) {
            for (const part of parts) {
              if (part.type !== "interactive-artifact" || seenArtifacts.has(part.artifactID)) continue
              seenArtifacts.add(part.artifactID)
              artifacts.push(InteractiveArtifactRecord.parse(await runRequest("interactiveArtifact.readSessionArtifact",
                target.sdk.interactiveArtifact.readSessionArtifact({ sessionID, artifactID: part.artifactID }, { signal }))))
            }
          }
          const attachments = await exportSnapshotAttachments(target, snapshot, info.projectID, artifacts, signal)
          return {
            schemaVersion: SESSION_SNAPSHOT_SCHEMA_VERSION,
            info,
            messages,
            ...(attachments.length > 0 ? { attachments } : {}),
            ...(artifacts.length > 0 ? { artifacts } : {}),
          }
        })()
      : undefined
  const renderPartText = (part: (typeof messages)[number]["parts"][number]): string | undefined => {
    if (part.type === "text") return part.text
    if (part.type === "file") return part.filename ?? part.mime
    if (part.type === "tool" && part.state.status === "completed") return part.tool + " · " + part.state.output
    if (part.type === "tool" && part.state.status === "error") return part.tool + " · " + part.state.failure.message
    return undefined
  }
  const isSystemContextPart = (part: (typeof messages)[number]["parts"][number]): boolean => {
    if (part.type !== "text") return false
    const record = part as { source?: unknown; kind?: unknown; synthetic?: unknown }
    return record.source === "system" || record.kind === "context" || record.synthetic === true
  }
  const formatMessageSections = (row: (typeof messages)[number]): string[] => {
    const speaker = participantLabel(row.info)
    const systemSpeaker = local("System context", "系统上下文")
    const sections: Array<{ heading: string; entries: string[] }> = []
    for (const part of row.parts) {
      const rendered = renderPartText(part)
      if (rendered === undefined) continue
      const heading = row.info.role === "user" && isSystemContextPart(part) ? systemSpeaker : speaker
      const tail = sections.at(-1)
      if (tail && tail.heading === heading) tail.entries.push(rendered)
      else sections.push({ heading, entries: [rendered] })
    }
    if (sections.length === 0) return [(md ? "## " : "") + speaker]
    return sections.map((section) => [(md ? "## " : "") + section.heading, ...section.entries].join("\n\n"))
  }
  const text =
    (format === "json"
      ? JSON.stringify(jsonPayload, null, 2)
      : [(md ? "# " : "") + info.title, ...messages.flatMap(formatMessageSections)].join("\n\n")) + "\n"
  if (path) await saveResult(path, text, signal)
  return text
}

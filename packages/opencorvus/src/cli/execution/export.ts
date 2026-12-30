import crypto from "node:crypto"
import { ArtifactSpace } from "@/artifact-space"
import { InteractiveArtifactRecord } from "@/interactive-artifact/schema"
import { AttachmentStore } from "../../storage/attachment-store"
import { NotFoundError } from "../../storage/db"
import {
  SESSION_SNAPSHOT_SCHEMA_VERSION,
  SessionSnapshotAttachmentError,
  assertTransferableSnapshotMessages,
  collectSnapshotAttachmentReferences,
  assertSnapshotReference,
  type SessionSnapshotArtifactPin,
  type SessionSnapshotAttachment,
} from "../../session/snapshot-transfer"
import { runRequest } from "../cmd/run-client"
import { assertCanonicalCliSessionID } from "../error"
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

function isConfirmedMissingAttachmentError(error: unknown): boolean {
  if (error instanceof NotFoundError) return true
  if (!error || typeof error !== "object") return false
  const candidate = error as { name?: unknown; data?: { statusCode?: unknown; operation?: unknown } }
  if (candidate.name === "NotFoundError") return true
  return (
    candidate.name === "RunError" &&
    candidate.data?.statusCode === 404 &&
    (candidate.data?.operation === "attachment.reference" || candidate.data?.operation === "attachment.get")
  )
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
  const missingUrls: string[] = []
  for (const ref of references) {
    let resolved: { reference: AttachmentStore.Reference; bytes: Buffer }
    try {
      resolved = target.remote
        ? await readRemoteAttachment(target, projectID, ref.name, ref.url, signal)
        : await AttachmentStore.readVerifiedReference({ projectID, mime: ref.mime, url: ref.url, signal })
    } catch (error) {
      if (isConfirmedMissingAttachmentError(error)) {
        missingUrls.push(ref.url)
        continue
      }
      throw error
    }
    const { reference, bytes } = resolved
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
  if (missingUrls.length > 0) {
    throw new SessionSnapshotAttachmentError({
      missingUrls,
      invalidUrls: [],
      message: `Session snapshot cannot be exported because attachments are missing (${missingUrls.join(", ")})`,
    })
  }
  return attachments
}

async function exportSnapshotArtifactPins(
  target: Target,
  projectID: string,
  sessionID: string,
  signal?: AbortSignal,
): Promise<SessionSnapshotArtifactPin[]> {
  if (!target.remote) {
    return ArtifactSpace.listSessionPins({ projectID, sessionID })
  }
  const pins: SessionSnapshotArtifactPin[] = []
  let cursor: { pinned: boolean; time: number; name?: string; id: string } | null = null
  for (;;) {
    const page = await runRequest(
      "space.listArtifacts",
      target.sdk.space.listArtifacts(
        {
          projectID,
          pinnedOnly: "true",
          includeArchived: "true",
          includeForkCopies: "true",
          includeScreenshots: "true",
          limit: 100,
          ...(cursor
            ? {
                cursorPinned: cursor.pinned ? "true" : "false",
                cursorTime: cursor.time,
                ...(cursor.name !== undefined ? { cursorName: cursor.name } : {}),
                cursorID: cursor.id,
              }
            : {}),
        },
        { signal },
      ),
    )
    for (const item of page.items) {
      if (item.sessionID === sessionID && item.pinned && typeof item.pinnedAt === "number") {
        pins.push({ entryID: item.id, pinnedAt: item.pinnedAt })
      }
    }
    if (!page.nextCursor) break
    cursor = page.nextCursor
  }
  return pins
}

/** Serialize literal source inside a CommonMark fenced code block that cannot be closed early by embedded fences. */
export function formatMarkdownFencedBlock(source: string, language = ""): string {
  let maxBackticks = 0
  for (const match of source.matchAll(/`+/g)) {
    if (match[0].length > maxBackticks) maxBackticks = match[0].length
  }
  const fence = "`".repeat(Math.max(3, maxBackticks + 1))
  const info = language.replace(/[`\r\n]/g, "").trim()
  const body = source.endsWith("\n") ? source.slice(0, -1) : source
  return `${fence}${info}\n${body}\n${fence}`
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
  assertCanonicalCliSessionID(sessionID, "sessionID")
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
  const snapshot = messages as Parameters<typeof collectSnapshotAttachmentReferences>[0]
  const artifacts: InteractiveArtifactRecord[] = []
  const artifactsByID = new Map<string, InteractiveArtifactRecord>()
  for (const { parts } of snapshot) {
    for (const part of parts) {
      if (part.type !== "interactive-artifact" || artifactsByID.has(part.artifactID)) continue
      const record = InteractiveArtifactRecord.parse(
        await runRequest(
          "interactiveArtifact.readSessionArtifact",
          target.sdk.interactiveArtifact.readSessionArtifact({ sessionID, artifactID: part.artifactID }, { signal }),
        ),
      )
      artifacts.push(record)
      artifactsByID.set(part.artifactID, record)
    }
  }
  const jsonPayload =
    format === "json"
      ? await (async () => {
          assertTransferableSnapshotMessages(snapshot)
          const [attachments, artifactPins] = await Promise.all([
            exportSnapshotAttachments(target, snapshot, info.projectID, artifacts, signal),
            exportSnapshotArtifactPins(target, info.projectID, sessionID, signal),
          ])
          return {
            schemaVersion: SESSION_SNAPSHOT_SCHEMA_VERSION,
            info,
            messages,
            ...(attachments.length > 0 ? { attachments } : {}),
            ...(artifacts.length > 0 ? { artifacts } : {}),
            ...(artifactPins.length > 0 ? { artifactPins } : {}),
          }
        })()
      : undefined
  const renderInteractiveArtifact = (part: Extract<(typeof messages)[number]["parts"][number], { type: "interactive-artifact" }>): string => {
    const record = artifactsByID.get(part.artifactID)
    const content = record?.payload
    if (!content) {
      const fallbackTitle = local("Interactive artifact", "交互产物")
      return md
        ? `### ${fallbackTitle}\n${local("Artifact ID", "产物编号")}: ${part.artifactID}`
        : `[${fallbackTitle}]\n${local("Artifact ID", "产物编号")}: ${part.artifactID}`
    }
    const header = md
      ? `### ${content.title} (${content.renderer})`
      : `[${local("Interactive artifact", "交互产物")}: ${content.title} (${content.renderer})]`
    if (content.renderer === "document@1") {
      return `${header}\n\n${content.markdown}`
    }
    if (content.renderer === "code@1") {
      const body = md ? formatMarkdownFencedBlock(content.source, content.language) : content.source
      return `${header}\n\n${body}`
    }
    if (content.renderer === "diagram@1") {
      const body = md ? formatMarkdownFencedBlock(content.source, "mermaid") : content.source
      return `${header}\n\n${body}`
    }
    if (content.renderer === "presentation@1") {
      const slides = content.slides.map((slide, index) => {
        const heading = md ? `#### ${index + 1}. ${slide.title}` : `${index + 1}. ${slide.title}`
        const notes = slide.notes?.trim()
          ? `\n\n${local("Speaker notes", "讲者备注")}: ${slide.notes.trim()}`
          : ""
        return `${heading}\n\n${slide.markdown}${notes}`
      })
      return `${header}\n\n${slides.join("\n\n")}`
    }
    if (content.renderer === "notebook@1") {
      const cells = content.cells.map((cell, index) => {
        if (cell.kind === "markdown") return cell.markdown
        const label =
          cell.executionCount !== undefined
            ? `${local("Code cell", "代码单元")} [${cell.executionCount}]`
            : `${local("Code cell", "代码单元")} ${index + 1}`
        const heading = md ? `#### ${label}` : `${label}:`
        const sourceBlock = md ? formatMarkdownFencedBlock(cell.source, cell.language) : cell.source
        const outputs = (cell.outputs ?? []).map((output) => {
          if (output.kind === "markdown") return output.markdown
          if (output.kind === "text") return md ? formatMarkdownFencedBlock(output.text, "") : output.text
          return md ? `![${output.alt}](${output.source.url})` : `[${output.alt}] (${output.source.url})`
        })
        return [heading, sourceBlock, ...outputs].filter(Boolean).join("\n\n")
      })
      return `${header}\n${local("Artifact ID", "产物编号")}: ${part.artifactID}\n\n${cells.join("\n\n")}`
    }
    return `${header}\n${local("Artifact ID", "产物编号")}: ${part.artifactID}`
  }
  const renderPartText = (part: (typeof messages)[number]["parts"][number]): string | undefined => {
    if (part.type === "text") return part.text
    if (part.type === "file") return part.filename ?? part.mime
    if (part.type === "interactive-artifact") return renderInteractiveArtifact(part)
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
    const isCompactionCheckpoint = row.info.role === "assistant" && row.info.summary === true
    const speaker = isCompactionCheckpoint
      ? `${local("Compaction summary", "压缩摘要")} (${row.info.id})`
      : participantLabel(row.info)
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

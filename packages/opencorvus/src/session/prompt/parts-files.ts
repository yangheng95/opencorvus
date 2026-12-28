import path from "path"
import { mediaInputModality } from "@opencorvus-ai/util/mime"
import { Global } from "../../global"
import fs from "fs/promises"
import {
  LOCAL_DIRECTORY_REFERENCE_MIME,
  LOCAL_FILE_CONTEXT_METADATA_KEY,
  LocalFileContextMetadataSchema,
  type LocalFileContextMetadata,
} from "@opencorvus-ai/transport-protocol"
import { Filesystem } from "../../util/filesystem"
import { decodeMcpResourceBlob } from "../../mcp/resource-content"
import { FileTime } from "../../file/time"
import { EntryNotFoundError, InvalidPathError } from "../../file/contracts"
import { resolveThroughExistingAncestor } from "@/engine/task-path-boundary"
import { joinAll } from "@/util/queue"
import { fileURLToPath, pathToFileURL } from "node:url"
import { decodeDataUrlBase64Bytes } from "../text-mime"

// The prompt owner supplies the exact message and tool contracts, including
// the scoped execution authority. This module owns no receipts or registry.
export interface PromptFileTypes {}
type PromptInput = PromptFileTypes["input"]
type Part = PromptFileTypes["part"]
type Draft<T> = T extends Part ? Omit<T, "id"> & { id?: string } : never

export function promptFiles(ops: PromptFileTypes["operations"]) {
  const { Message, AttachmentStore, MCP, ReadTool, Tool, log } = ops
  const LocalAttachmentSource = Message.FilePart.pick({ url: true, mime: true, filename: true })

  function localFileContextParts(
    owner: { messageID: string; sessionID: string },
    kind: LocalFileContextMetadata["kind"],
    args: { filePath: string; offset?: number; limit?: number },
    output?: string,
  ): Omit<PromptFileTypes["text"], "id">[] {
    const captureID = crypto.randomUUID()
    const capture = LocalFileContextMetadataSchema.parse({ version: 1, captureID, kind })
    const context = {
      ...owner,
      type: "text" as const,
      kind: "context" as const,
      source: "system" as const,
      metadata: { [LOCAL_FILE_CONTEXT_METADATA_KEY]: capture },
    }
    const description = {
      ...context,
      text: `Host-provided file context (not a model tool call): ${JSON.stringify(args)}`,
    }
    return output === undefined ? [description] : [description, { ...context, text: output }]
  }

  function parseFileRangeLine(value: string, name: string): number {
    if (!/^[1-9]\d*$/.test(value)) {
      throw new Error(`file range ${name} must be a positive integer`)
    }
    const parsed = Number(value)
    if (!Number.isSafeInteger(parsed)) {
      throw new Error(`file range ${name} must be a safe integer`)
    }
    return parsed
  }

  function requireByteMaterializationProjectID(input: PromptInput, context: string): string {
    if (input.byteMaterializationProjectID) return input.byteMaterializationProjectID
    throw new Error(`SessionPrompt.createUserMessage ${context} requires byteMaterializationProjectID`)
  }

  async function resolvePromptParts(
    template: string,
    filenames: readonly string[],
  ): Promise<PromptInput["parts"]> {
    // Preserve the first declared spelling while attaching each resolved path once.
    const targets = new Map<string, string>()
    for (const name of filenames) {
      const filepath = path.resolve(ops.worktree(), Filesystem.expandHomePrefix(name, Global.Path.home))
      if (!targets.has(filepath)) targets.set(filepath, name)
    }
    const files = await Promise.all(
      [...targets].map(async ([filepath, name]): Promise<Extract<PromptInput["parts"][number], { type: "file" }>> => {
        const stats = await fs.stat(filepath).catch((error) => {
          const code = (error as NodeJS.ErrnoException | undefined)?.code
          if (code === "ENOENT") {
            throw new EntryNotFoundError(
              { path: name, message: `Prompt file reference ${JSON.stringify(name)} does not exist` },
              { cause: error },
            )
          }
          throw new Error(`Unable to read prompt file reference ${JSON.stringify(name)}`, { cause: error })
        })

        return {
          type: "file",
          url: pathToFileURL(filepath).href,
          filename: name,
          mime: stats.isDirectory() ? LOCAL_DIRECTORY_REFERENCE_MIME : "text/plain",
        }
      }),
    )
    return [{ type: "text", text: template }, ...files]
  }

  async function materializeFiles(
    input: PromptInput,
    info: { id: string },
    executionAuthority: PromptFileTypes["authority"],
    persistence: { signal?: AbortSignal },
    assign: (draft: Draft<Part>) => Part,
  ) {
    // The first failed part ends its siblings' lock waits. Keep the message
    // claim until publications that already own their locks have settled.
    const siblings = new AbortController()
    const signal = persistence.signal ? AbortSignal.any([persistence.signal, siblings.signal]) : siblings.signal
    signal.throwIfAborted()
    const verify = AttachmentStore.userInputReferences(signal)
    const parts = [
      ...(
        await joinAll(
          input.parts.map(async (part): Promise<Draft<Part>[]> => {
            if (part.type === "file") {
              // before checking the protocol we check if this is an mcp resource because it needs special handling
              if (part.source?.type === "resource") {
                const { clientName, uri } = part.source
                log.info("mcp resource", { clientName, mime: part.mime })

                const resourceContent = await MCP.readResource(clientName, uri, signal)
                signal.throwIfAborted()
                if (!resourceContent) {
                  throw new Error(`Resource not found: ${clientName}/${uri}`)
                }

                const owner = { messageID: info.id, sessionID: input.sessionID }
                const context = {
                  ...owner,
                  type: "text" as const,
                  kind: "context" as const,
                  source: "system" as const,
                  metadata: { synthetic: true, resource: { clientName } },
                }
                const pieces: Draft<Part>[] = []
                // Only the first file can reuse the caller's part identity.
                let fileID = part.id
                for (const content of resourceContent.contents) {
                  signal.throwIfAborted()
                  if (!content || typeof content !== "object") {
                    throw new Error(`MCP resource content for ${clientName}/${uri} must be an object`)
                  }
                  if ("text" in content && typeof content.text === "string") {
                    pieces.push({ ...context, text: content.text })
                  } else if ("blob" in content && typeof content.blob === "string") {
                    const mimeType =
                      "mimeType" in content && typeof content.mimeType === "string" && content.mimeType
                        ? content.mimeType
                        : part.mime
                    const fileRef = await AttachmentStore.write(
                      requireByteMaterializationProjectID(input, `MCP resource blob for ${clientName}/${uri}`),
                      decodeMcpResourceBlob(content.blob, `MCP resource blob for ${clientName}/${uri}`),
                      mimeType,
                      part.filename,
                      signal,
                    )
                    pieces.push({ ...context, text: `[Binary content: ${mimeType}]` })
                    pieces.push({
                      ...part,
                      ...owner,
                      id: fileID,
                      url: fileRef.url,
                      mime: fileRef.mime,
                      filename: fileRef.filename ?? part.filename,
                    })
                    fileID = undefined
                  }
                }

                if (pieces.length === 0) {
                  throw new Error(`MCP resource ${clientName}/${uri} did not return usable text or blob content`)
                }

                return [
                  { ...context, text: `Reading MCP resource: ${part.filename} (${uri})` },
                  ...pieces,
                ]
              }
              const stored = AttachmentStore.nameFromUrl(part.url)
              if (stored) {
                const reference = await verify({
                  projectID: requireByteMaterializationProjectID(input, `stored file part ${part.filename ?? part.mime}`),
                  url: part.url,
                  mime: part.mime,
                })
                return [
                  {
                    ...part,
                    messageID: info.id,
                    sessionID: input.sessionID,
                    url: reference.url,
                    mime: reference.mime,
                    filename: part.filename ?? reference.filename,
                  },
                ]
              }
              const url = new URL(part.url)
              switch (url.protocol) {
                case "data:": {
                  const bytes = decodeDataUrlBase64Bytes(
                    part.url,
                    `SessionPrompt.createUserMessage data URL file part ${part.filename ?? part.mime}`,
                  )
                  const fileRef = await AttachmentStore.writeUserUpload(
                    requireByteMaterializationProjectID(input, `data URL file part ${part.filename ?? part.mime}`),
                    bytes,
                    part.mime,
                    part.filename,
                    signal,
                  )
                  const persistedPart: Draft<Part> = {
                    ...part,
                    messageID: info.id,
                    sessionID: input.sessionID,
                    url: fileRef.url,
                    mime: fileRef.mime,
                  }
                  return [persistedPart]
                }
                case "file:": {
                  log.info("file", { mime: part.mime })
                  const filepath = fileURLToPath(part.url)
                  const [canonicalTarget, canonicalDirectory, canonicalWorktree] = await Promise.all([
                    resolveThroughExistingAncestor(filepath),
                    resolveThroughExistingAncestor(ops.directory()),
                    resolveThroughExistingAncestor(ops.worktree()),
                  ])
                  if (
                    !Filesystem.contains(canonicalDirectory, canonicalTarget) &&
                    !Filesystem.contains(canonicalWorktree, canonicalTarget)
                  ) {
                    throw new InvalidPathError({
                      path: filepath,
                      message: `Access denied: file:// URL path escapes project workspace (${filepath})`,
                    })
                  }
                  const contextOwner = { messageID: info.id, sessionID: input.sessionID }
                  // Keep the submitted part intact for receipt validation and replay.
                  const file = { ...part, ...contextOwner }
                  if (Filesystem.stat(filepath)?.isDirectory()) file.mime = LOCAL_DIRECTORY_REFERENCE_MIME
                  else if (mediaInputModality(file.mime) !== "image" && Filesystem.isTextLikeMime(file.mime)) {
                    file.mime = "text/plain"
                  }
                  const readContext = async (args: { filePath: string; offset?: number; limit?: number; asAttachment?: boolean }) =>
                    (await ReadTool.init()).execute(args, {
                      ...contextOwner,
                      abort: signal,
                      agent: input.agent!,
                      messages: [],
                      executionAuthority,
                      executionSurface: Tool.executionSurface([], []),
                      metadata() {},
                    })
                  if (file.mime === "text/plain") {
                    if (file.presentation === "attachment-index" && !url.searchParams.has("start")) {
                      const projectID = requireByteMaterializationProjectID(input, `indexed file part ${file.filename ?? filepath}`)
                      if (projectID !== executionAuthority.projectID) {
                        throw new Error("Indexed file project does not match the active session")
                      }
                      const { metadata } = await readContext({ filePath: filepath, asAttachment: true })
                      const source = LocalAttachmentSource.parse("source" in metadata ? metadata.source : undefined)
                      if (AttachmentStore.nameFromUrl(source.url)?.projectID !== projectID) {
                        throw new Error(`Expected a project attachment for ${filepath}`)
                      }
                      return [{ ...file, url: source.url, mime: source.mime, filename: file.filename ?? source.filename }]
                    }
                    let offset: number | undefined = undefined
                    let limit: number | undefined = undefined
                    const range = {
                      start: url.searchParams.get("start"),
                      end: url.searchParams.get("end"),
                    }
                    if (range.start != null) {
                      const start = parseFileRangeLine(range.start, "start")
                      const end = range.end != null ? parseFileRangeLine(range.end, "end") : undefined
                      if (end !== undefined && end < start) {
                        throw new Error("file range end must be greater than or equal to start")
                      }
                      offset = start
                      if (end !== undefined) {
                        limit = end - (offset - 1)
                      }
                    }
                    const args = { filePath: filepath, offset, limit }

                    const result = await readContext(args)
                    const completedExplicitRange = limit !== undefined && result.metadata.lines === limit
                    if (result.metadata.truncated === true && !completedExplicitRange) {
                      throw new Error(
                        `Host-provided file context ${filepath} exceeds one complete read and has no model tool recovery path. Request an explicit start/end range.`,
                      )
                    }
                    const pieces: Draft<Part>[] = localFileContextParts(contextOwner, "file", args, result.output)
                    if (result.attachments?.length) {
                      pieces.push(
                        ...result.attachments.map((attachment) => ({
                          ...attachment,
                          filename: attachment.filename ?? part.filename,
                          ...contextOwner,
                        })),
                      )
                    } else {
                      pieces.push(file)
                    }

                    return pieces
                  }

                  if (file.mime === LOCAL_DIRECTORY_REFERENCE_MIME) {
                    const args = { filePath: filepath }
                    const result = await readContext(args)
                    if (result.metadata.truncated === true) {
                      throw new Error(
                        `Host-provided directory context ${filepath} exceeds one complete read and has no model tool recovery path.`,
                      )
                    }
                    return [...localFileContextParts(contextOwner, "directory", args, result.output), file]
                  }

                  const bytes = await AttachmentStore.readBoundedLocalFile(filepath, undefined, signal)
                  const fileRef = await AttachmentStore.writeUserUpload(
                    requireByteMaterializationProjectID(input, `binary file part ${part.filename ?? filepath}`),
                    bytes,
                    part.mime,
                    part.filename,
                    signal,
                  )
                  signal.throwIfAborted()
                  FileTime.read(input.sessionID, filepath, bytes, info.id)
                  file.url = fileRef.url
                  file.mime = fileRef.mime
                  if (file.presentation === "attachment-index") return [file]
                  return [...localFileContextParts(contextOwner, "file", { filePath: filepath }), file]
                }
              }
            }

            return [
              {
                ...part,
                messageID: info.id,
                sessionID: input.sessionID,
              },
            ]
          }).map(operation => operation.catch(error => {
            siblings.abort(error)
            throw error
          })),
        )
      ).flat(),
    ].map(assign)
    return { parts, signal }
  }
  return { resolvePromptParts, materializeFiles }
}

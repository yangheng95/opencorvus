import { local, t } from "../interactive/i18n"
import { NamedError } from "@opencorvus-ai/util/error"
import z from "zod"
import { readFile, stat } from "node:fs/promises"
import { decodeUtf8Text, TextDecodingError } from "@opencorvus-ai/util/text-decoding"
import { commands } from "../command-info"
import type { Argv } from "yargs"
import { targetOptions } from "./run"
import { attachDirectory } from "./attach"
import { CliInputError } from "../error"
import { cmd } from "./cmd"
import { EOL } from "os"
import { Identifier } from "../../id/id"
import { requireTimelineEntityOrderKey, timelineOrderKey } from "../../timeline/order"

type SessionSnapshot = Awaited<ReturnType<typeof readSessionImportFile>>

export const ImportFileMissingError = NamedError.create(
  "ImportFileMissingError",
  z.object({
    file: z.string(),
    message: z.string(),
  }),
)

export const ImportFileInvalidJsonError = NamedError.create(
  "ImportFileInvalidJsonError",
  z.object({
    file: z.string(),
    message: z.string(),
  }),
)

export const ImportFileInvalidSnapshotError = NamedError.create(
  "ImportFileInvalidSnapshotError",
  z.object({
    file: z.string(),
    message: z.string(),
  }),
)

export const ImportProjectDirectoryMismatchError = NamedError.create(
  "ImportProjectDirectoryMismatchError",
  z.object({
    file: z.string(),
    sessionID: z.string(),
    snapshotDirectory: z.string(),
    targetDirectory: z.string(),
    message: z.string(),
  }),
)

export const ImportDeletedSessionFencedError = NamedError.create(
  "ImportDeletedSessionFencedError",
  z.object({
    file: z.string(),
    sessionID: z.string(),
    message: z.string(),
  }),
)

function isTranscriptExportShape(value: unknown): boolean {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false
  const record = value as Record<string, unknown>
  return (
    !("info" in record) &&
    typeof record.session === "object" &&
    record.session !== null &&
    Array.isArray(record.messages)
  )
}

function formatSnapshotValidationDetail(error: z.ZodError): string {
  const first = error.issues[0]
  if (!first) return "invalid snapshot structure"
  const fieldPath = first.path.length > 0 ? first.path.join(".") : "<root>"
  return `${fieldPath}: ${first.message}`
}

export async function readSessionImportFile(file: string) {
  const { Session } = await import("../../session")
  const { assertSupportedSnapshotSchemaVersion } = await import("../../session/snapshot-transfer")
  const { Filesystem } = await import("../../util/filesystem")
  const { findDuplicateJsonObjectKey } = await import("../../server/json-duplicate-key")
  try {
    const fileStat = await stat(file)
    if (!fileStat.isFile()) {
      throw new CliInputError({
        message: local(
          `Import path must be a regular file, not a directory: ${file}`,
          `导入路径必须是普通文件，不能是目录：${file}`,
        ),
      })
    }
    let rawText: string
    try {
      rawText = decodeUtf8Text(await readFile(file))
    } catch (error) {
      if (error instanceof TextDecodingError || error instanceof TypeError) {
        throw new ImportFileInvalidJsonError(
          {
            file,
            message: local(
              `Import file is not valid UTF-8 text: ${file}`,
              `导入文件不是有效的 UTF-8 文本：${file}`,
            ),
          },
          { cause: error },
        )
      }
      throw error
    }
    const duplicateKey = findDuplicateJsonObjectKey(rawText)
    if (duplicateKey !== undefined) {
      throw new ImportFileInvalidJsonError({
        file,
        message: local(
          `Import file contains duplicate JSON key "${duplicateKey}": ${file}`,
          `导入文件包含重复的 JSON 键 "${duplicateKey}"：${file}`,
        ),
      })
    }
    const raw: unknown = JSON.parse(rawText)
    if (raw && typeof raw === "object" && "schemaVersion" in raw) {
      assertSupportedSnapshotSchemaVersion((raw as { schemaVersion?: unknown }).schemaVersion)
    }
    if (isTranscriptExportShape(raw)) {
      throw new ImportFileInvalidSnapshotError({
        file,
        message: local(
          `Import file is a session transcript, not an importable JSON snapshot: ${file}. Export a snapshot with \`opencorvus export <sessionID> --format json\`.`,
          `导入文件是会话记录（transcript），不是可导入的 JSON 快照：${file}。请使用 \`opencorvus export <sessionID> --format json\` 导出快照。`,
        ),
      })
    }
    const parsed = Session.importSnapshot.schema.safeParse(raw)
    if (!parsed.success) {
      const detail = formatSnapshotValidationDetail(parsed.error)
      throw new ImportFileInvalidSnapshotError(
        {
          file,
          message: local(
            `Invalid session snapshot in ${file} (${detail}). Export a valid snapshot with \`opencorvus export <sessionID> --format json\`.`,
            `${file} 中的会话快照结构无效（${detail}）。请使用 \`opencorvus export <sessionID> --format json\` 导出有效快照。`,
          ),
        },
        { cause: parsed.error },
      )
    }
    return parsed.data
  } catch (error) {
    if (Filesystem.isEnoent(error)) {
      throw new ImportFileMissingError({ file, message: local("Import file not found: ", "未找到导入文件：") + file }, { cause: error })
    }
    if (error instanceof SyntaxError) {
      throw new ImportFileInvalidJsonError({ file, message: local("Import file is not valid JSON: ", "导入文件不是有效的 JSON：") + file }, { cause: error })
    }
    throw error
  }
}

export async function resolveImportDirectory(rawDir?: string): Promise<string> {
  const directory = attachDirectory(rawDir)
  if (!(await stat(directory).catch(() => undefined))?.isDirectory()) {
    throw new CliInputError({ message: t("invalidDir", { path: directory }) })
  }
  return directory
}

function buildImportDirectoryMismatchError(input: {
  file: string
  sessionID: string
  expectedDir: string
  targetDirectory: string
}) {
  return new ImportProjectDirectoryMismatchError({
    file: input.file,
    sessionID: input.sessionID,
    snapshotDirectory: input.expectedDir,
    targetDirectory: input.targetDirectory,
    message: local(
      `Session snapshot ${input.sessionID} belongs to project directory "${input.expectedDir}", not "${input.targetDirectory}". Re-run with \`--dir "${input.expectedDir}"\`.`,
      `会话快照 ${input.sessionID} 属于项目目录 "${input.expectedDir}"，与当前目录 "${input.targetDirectory}" 不匹配。请使用 \`--dir "${input.expectedDir}"\` 重新导入。`,
    ),
  })
}

/**
 * Atomically remap a session snapshot's session ID, message IDs, part IDs,
 * canonical timeline orderKeys, and internal session references so a snapshot
 * exported from a permanently deleted session can be imported under a fresh ID.
 */
export function remapSessionSnapshotIDs(snapshot: SessionSnapshot): SessionSnapshot {
  const oldSessionID = snapshot.info.id
  const newSessionID = Identifier.descending("session")
  const messageIDMap = new Map<string, string>()
  const partIDMap = new Map<string, string>()
  for (const entry of snapshot.messages) {
    messageIDMap.set(entry.info.id, Identifier.ascending("message"))
    for (const part of entry.parts) {
      partIDMap.set(part.id, Identifier.ascending("part"))
    }
  }
  const artifactIDMap = new Map<string, string>()
  for (const artifact of snapshot.artifacts ?? []) {
    artifactIDMap.set(artifact.id, Identifier.ascending("artifact"))
  }

  const messages = snapshot.messages.map((entry) => {
    const newMessageID = messageIDMap.get(entry.info.id)!
    const infoTime = entry.info.time.created
    const remappedParentID =
      entry.info.role === "assistant" && entry.info.parentID
        ? (messageIDMap.get(entry.info.parentID) ?? entry.info.parentID)
        : undefined
    const infoOrderKey = entry.info.orderKey
      ? timelineOrderKey({
          domain: "message",
          time: requireTimelineEntityOrderKey(entry.info.orderKey, "message", entry.info.id).timeCreated,
          id: newMessageID,
        })
      : timelineOrderKey({ domain: "message", time: infoTime, id: newMessageID })
    const remappedInfo =
      entry.info.role === "assistant"
        ? {
            ...entry.info,
            id: newMessageID,
            sessionID: newSessionID,
            parentID: remappedParentID!,
            ...(Array.isArray(entry.info.acceptedInputMessageIDs)
              ? {
                  acceptedInputMessageIDs: entry.info.acceptedInputMessageIDs.map(
                    (id) => messageIDMap.get(id) ?? id,
                  ),
                }
              : {}),
            orderKey: infoOrderKey,
          }
        : {
            ...entry.info,
            id: newMessageID,
            sessionID: newSessionID,
            orderKey: infoOrderKey,
          }
    const parts = entry.parts.map((part) => {
      const newPartID = partIDMap.get(part.id) ?? Identifier.ascending("part")
      const partOrderKey = part.orderKey
        ? timelineOrderKey({
            domain: "part",
            time: requireTimelineEntityOrderKey(part.orderKey, "part", part.id).timeCreated,
            id: newPartID,
          })
        : undefined
      const remappedToolPartID =
        "toolPartID" in part && typeof part.toolPartID === "string"
          ? { toolPartID: partIDMap.get(part.toolPartID) ?? part.toolPartID }
          : {}
      if (part.type === "interactive-artifact") {
        return {
          ...part,
          ...remappedToolPartID,
          id: newPartID,
          sessionID: newSessionID,
          messageID: newMessageID,
          artifactID: artifactIDMap.get(part.artifactID) ?? part.artifactID,
          ...(partOrderKey ? { orderKey: partOrderKey } : {}),
        }
      }
      if (part.type === "compaction") {
        return {
          ...part,
          id: newPartID,
          sessionID: newSessionID,
          messageID: newMessageID,
          ...(part.anchor_id ? { anchor_id: messageIDMap.get(part.anchor_id) ?? part.anchor_id } : {}),
          ...(part.tail_start_id ? { tail_start_id: messageIDMap.get(part.tail_start_id) ?? part.tail_start_id } : {}),
          ...(Array.isArray(part.covered_parts)
            ? {
                covered_parts: part.covered_parts.map((entry) => ({
                  ...entry,
                  messageID: messageIDMap.get(entry.messageID) ?? entry.messageID,
                  parts: entry.parts.map((covered) => ({
                    ...covered,
                    partID: partIDMap.get(covered.partID) ?? covered.partID,
                  })),
                })),
              }
            : {}),
          ...(partOrderKey ? { orderKey: partOrderKey } : {}),
        }
      }
      return {
        ...part,
        ...remappedToolPartID,
        id: newPartID,
        sessionID: newSessionID,
        messageID: newMessageID,
        ...(partOrderKey ? { orderKey: partOrderKey } : {}),
      }
    })
    return { info: remappedInfo, parts }
  })

  const rawMetadata = snapshot.info.metadata
  let remappedMetadata = rawMetadata
  if (rawMetadata && typeof rawMetadata === "object" && !Array.isArray(rawMetadata)) {
    const copy = { ...(rawMetadata as Record<string, unknown>) }
    if (Array.isArray(copy.rolloutImportedMessageIDs)) {
      copy.rolloutImportedMessageIDs = copy.rolloutImportedMessageIDs.map((id) =>
        typeof id === "string" ? (messageIDMap.get(id) ?? id) : id,
      )
    }
    if (copy.sideChat && typeof copy.sideChat === "object" && !Array.isArray(copy.sideChat)) {
      const sideChatCopy = { ...(copy.sideChat as Record<string, unknown>) }
      if (Array.isArray(sideChatCopy.inheritedMessageIDs)) {
        sideChatCopy.inheritedMessageIDs = sideChatCopy.inheritedMessageIDs.map((id) =>
          typeof id === "string" ? (messageIDMap.get(id) ?? id) : id,
        )
      }
      copy.sideChat = sideChatCopy
    }
    remappedMetadata = copy as typeof rawMetadata
  }

  const artifactPins = snapshot.artifactPins?.map((pin) => {
    let entryID = pin.entryID.replaceAll(oldSessionID, newSessionID)
    for (const [oldID, newID] of artifactIDMap) {
      entryID = entryID.replaceAll(oldID, newID)
    }
    for (const [oldID, newID] of messageIDMap) {
      entryID = entryID.replaceAll(oldID, newID)
    }
    return { ...pin, entryID }
  })

  const artifacts = snapshot.artifacts?.map((artifact) => ({
    ...artifact,
    id: artifactIDMap.get(artifact.id) ?? artifact.id,
    sessionID: artifact.sessionID === oldSessionID ? newSessionID : artifact.sessionID,
    messageID: messageIDMap.get(artifact.messageID) ?? artifact.messageID,
  }))

  return {
    ...snapshot,
    info: {
      ...snapshot.info,
      id: newSessionID,
      parentID: undefined,
      ...(remappedMetadata !== undefined ? { metadata: remappedMetadata } : {}),
    },
    messages,
    ...(artifactPins ? { artifactPins } : {}),
    ...(artifacts ? { artifacts } : {}),
  }
}

export async function importSessionFromFile(
  file: string,
  rawDir?: string,
  options?: { newID?: boolean },
): Promise<string> {
  const directory = await resolveImportDirectory(rawDir)
  const rawExportData = await readSessionImportFile(file)
  const exportData = options?.newID ? remapSessionSnapshotIDs(rawExportData) : rawExportData
  const { Project } = await import("../../project/project")
  const { Session } = await import("../../session")
  const { Instance } = await import("../../project/instance")
  const { bootstrap } = await import("../bootstrap")
  const preview = await Project.fromDirectory(directory, { persistRegistration: false })
  if (exportData.info.projectID !== preview.project.id) {
    throw buildImportDirectoryMismatchError({
      file,
      sessionID: exportData.info.id,
      expectedDir: exportData.info.directory,
      targetDirectory: directory,
    })
  }
  let importedID = ""
  await bootstrap(
    directory,
    async () => {
      if (exportData.info.projectID !== Instance.project.id) {
        throw buildImportDirectoryMismatchError({
          file,
          sessionID: exportData.info.id,
          expectedDir: exportData.info.directory,
          targetDirectory: directory,
        })
      }
      await Instance.ensureRegistered()
      try {
        await Session.importSnapshot(exportData)
      } catch (error) {
        const { SessionDeletionFenceError } = await import("../../session/deletion-authority")
        if (error instanceof SessionDeletionFenceError) {
          throw new ImportDeletedSessionFencedError(
            {
              file,
              sessionID: exportData.info.id,
              message: local(
                `Session ${exportData.info.id} is being deleted or has been deleted, so ${file} cannot be reimported under that permanently fenced ID. \`opencorvus import\` preserves the snapshot's original session ID and has no remap option; to transfer history under a new session ID, import a previously exported JSONL rollout (\`opencorvus session rollout <sessionID>\`) into an empty session with \`opencorvus session import-rollout\`.`,
                `会话 ${exportData.info.id} 正在删除或已被删除，该会话标识已被永久封禁，无法重新导入 ${file}。\`opencorvus import\` 会保留快照中的原始会话标识且不支持重映射；如需在新会话标识下迁移历史，请将此前通过 \`opencorvus session rollout <sessionID>\` 导出的 JSONL 会话记录使用 \`opencorvus session import-rollout\` 导入到一个空会话。`,
              ),
            },
            { cause: error },
          )
        }
        throw error
      }
      importedID = exportData.info.id
    },
    "identity",
    { persistRegistration: false },
  )
  return importedID
}

export const ImportCommand = cmd({
  ...commands.import,
  builder: (yargs: Argv) => {
    return yargs
      .positional("file", {
        describe: local("path to JSON file", "JSON 文件路径"),
        type: "string",
        demandOption: true,
      })
      .options({
        dir: targetOptions.dir,
        "new-id": {
          type: "boolean",
          default: false,
          describe: local(
            "assign fresh session, message, and part IDs so snapshots of deleted sessions can be reimported cleanly",
            "分配新的会话、消息与部件 ID，以便将已删除会话的快照重新导入为新会话",
          ),
        },
      })
  },
  handler: async (args) => {
    const importedID = await importSessionFromFile(args.file, args.dir, { newID: Boolean(args["new-id"]) })
    process.stdout.write(local("Imported session: ", "已导入会话：") + importedID)
    process.stdout.write(EOL)
  },
})

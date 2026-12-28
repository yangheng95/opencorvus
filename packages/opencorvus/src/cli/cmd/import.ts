import { local, t } from "../interactive/i18n"
import { NamedError } from "@opencorvus-ai/util/error"
import z from "zod"
import { stat } from "node:fs/promises"
import { commands } from "../command-info"
import type { Argv } from "yargs"
import { targetOptions } from "./run"
import { attachDirectory } from "./attach"
import { cmd } from "./cmd"
import { EOL } from "os"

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
    const rawText = await Filesystem.readText(file)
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
    throw new Error(t("invalidDir", { path: directory }))
  }
  return directory
}

export async function importSessionFromFile(file: string, rawDir?: string): Promise<string> {
  const { Session } = await import("../../session")
  const { Instance } = await import("../../project/instance")
  const { bootstrap } = await import("../bootstrap")
  const directory = await resolveImportDirectory(rawDir)
  let importedID = ""
  await bootstrap(
    directory,
    async () => {
      const exportData = await readSessionImportFile(file)
      if (exportData.info.projectID !== Instance.project.id) {
        const expectedDir = exportData.info.directory
        throw new ImportProjectDirectoryMismatchError({
          file,
          sessionID: exportData.info.id,
          snapshotDirectory: expectedDir,
          targetDirectory: directory,
          message: local(
            `Session snapshot ${exportData.info.id} belongs to project directory "${expectedDir}", not "${directory}". Re-run with \`--dir "${expectedDir}"\`.`,
            `会话快照 ${exportData.info.id} 属于项目目录 "${expectedDir}"，与当前目录 "${directory}" 不匹配。请使用 \`--dir "${expectedDir}"\` 重新导入。`,
          ),
        })
      }
      await Session.importSnapshot(exportData)
      importedID = exportData.info.id
    },
    "identity",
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
      })
  },
  handler: async (args) => {
    const importedID = await importSessionFromFile(args.file, args.dir)
    process.stdout.write(local("Imported session: ", "已导入会话：") + importedID)
    process.stdout.write(EOL)
  },
})

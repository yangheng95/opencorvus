import { local } from "../interactive/i18n"
import { NamedError } from "@opencorvus-ai/util/error"
import z from "zod"
import { commands } from "../command-info"
import type { Argv } from "yargs"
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
  try {
    const raw = await Filesystem.readJson<unknown>(file)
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

export const ImportCommand = cmd({
  ...commands.import,
  builder: (yargs: Argv) => {
    return yargs.positional("file", {
      describe: local("path to JSON file", "JSON 文件路径"),
      type: "string",
      demandOption: true,
    })
  },
  handler: async (args) => {
    const { Session } = await import("../../session")
    const { bootstrap } = await import("../bootstrap")
    await bootstrap(process.cwd(), async () => {
      const exportData = await readSessionImportFile(args.file)
      await Session.importSnapshot(exportData)

      process.stdout.write(local("Imported session: ", "已导入会话：") + exportData.info.id)
      process.stdout.write(EOL)
    }, "identity")
  },
})

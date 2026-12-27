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

export async function readSessionImportFile(file: string) {
  const { Session } = await import("../../session")
  const { assertSupportedSnapshotSchemaVersion } = await import("../../session/snapshot-transfer")
  const { Filesystem } = await import("../../util/filesystem")
  try {
    const raw = await Filesystem.readJson<Parameters<typeof Session.importSnapshot>[0]>(file)
    if (raw && typeof raw === "object" && "schemaVersion" in raw) {
      assertSupportedSnapshotSchemaVersion((raw as { schemaVersion?: unknown }).schemaVersion)
    }
    return raw
  } catch (error) {
    if (Filesystem.isEnoent(error)) {
      throw new ImportFileMissingError({ file, message: `Import file not found: ${file}` })
    }
    if (error instanceof SyntaxError) {
      throw new ImportFileInvalidJsonError({ file, message: `Import file is not valid JSON: ${file}` }, { cause: error })
    }
    throw error
  }
}

export const ImportCommand = cmd({
  ...commands.import,
  builder: (yargs: Argv) => {
    return yargs.positional("file", {
      describe: "path to JSON file",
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

      process.stdout.write(`Imported session: ${exportData.info.id}`)
      process.stdout.write(EOL)
    })
  },
})

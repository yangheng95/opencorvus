import type { Argv } from "yargs"
import { Session } from "../../session"
import { cmd } from "./cmd"
import { bootstrap } from "../bootstrap"
import { EOL } from "os"
import { Filesystem } from "../../util/filesystem"

class ImportFileMissingError extends Error {
  constructor(file: string) {
    super(`Import file not found: ${file}`)
    this.name = "ImportFileMissingError"
  }
}

class ImportFileInvalidJsonError extends Error {
  constructor(file: string, options?: ErrorOptions) {
    super(`Import file is not valid JSON: ${file}`, options)
    this.name = "ImportFileInvalidJsonError"
  }
}

async function readSessionImportFile(file: string) {
  try {
    return await Filesystem.readJson<Parameters<typeof Session.importSnapshot>[0]>(file)
  } catch (error) {
    if (Filesystem.isEnoent(error)) throw new ImportFileMissingError(file)
    if (error instanceof SyntaxError) throw new ImportFileInvalidJsonError(file, { cause: error })
    throw error
  }
}

export const ImportCommand = cmd({
  command: "import <file>",
  describe: "import session data from JSON file",
  builder: (yargs: Argv) => {
    return yargs.positional("file", {
      describe: "path to JSON file",
      type: "string",
      demandOption: true,
    })
  },
  handler: async (args) => {
    await bootstrap(process.cwd(), async () => {
      const exportData = await readSessionImportFile(args.file)
      await Session.importSnapshot(exportData)

      process.stdout.write(`Imported session: ${exportData.info.id}`)
      process.stdout.write(EOL)
    })
  },
})

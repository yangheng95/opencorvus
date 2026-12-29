import { EOL } from "os"
import { CliInputError } from "../../error"
import { local } from "../../interactive/i18n"
import { cmd } from "../cmd"

const FileSearchCommand = cmd({
  command: "search <query>",
  describe: "search files by query",
  builder: (yargs) =>
    yargs.positional("query", {
      type: "string",
      demandOption: true,
      description: "Search query",
    }),
  async handler(args) {
    const { File } = await import("../../../file")
    const { bootstrap } = await import("../../bootstrap")
    await bootstrap(
      process.cwd(),
      async () => {
        const results = await File.search({ query: args.query })
        process.stdout.write(results.join(EOL) + EOL)
      },
      "identity",
      { persistRegistration: false },
    )
  },
})

const FileReadCommand = cmd({
  command: "read <path>",
  describe: "read file contents as JSON",
  builder: (yargs) =>
    yargs.positional("path", {
      type: "string",
      demandOption: true,
      description: "File path to read",
    }),
  async handler(args) {
    const { File } = await import("../../../file")
    const { bootstrap } = await import("../../bootstrap")
    await bootstrap(
      process.cwd(),
      async () => {
        const content = await File.read(args.path)
        process.stdout.write(JSON.stringify(content, null, 2) + EOL)
      },
      "identity",
      { persistRegistration: false },
    )
  },
})

const FileStatusCommand = cmd({
  command: "status",
  describe: "show file status information",
  builder: (yargs) => yargs,
  async handler() {
    const { File } = await import("../../../file")
    const { bootstrap } = await import("../../bootstrap")
    await bootstrap(
      process.cwd(),
      async () => {
        const status = await File.status()
        process.stdout.write(JSON.stringify(status, null, 2) + EOL)
      },
      "identity",
      { persistRegistration: false },
    )
  },
})

const FileListCommand = cmd({
  command: "list <path>",
  describe: "list files in a directory",
  builder: (yargs) =>
    yargs.positional("path", {
      type: "string",
      demandOption: true,
      description: "File path to list",
    }),
  async handler(args) {
    const { File } = await import("../../../file")
    const { bootstrap } = await import("../../bootstrap")
    await bootstrap(
      process.cwd(),
      async () => {
        const files = await File.list(args.path)
        process.stdout.write(JSON.stringify(files, null, 2) + EOL)
      },
      "identity",
      { persistRegistration: false },
    )
  },
})

const FileTreeCommand = cmd({
  command: "tree [dir]",
  describe: "show directory tree",
  builder: (yargs) =>
    yargs.positional("dir", {
      type: "string",
      description: "Directory to tree",
      default: process.cwd(),
    }),
  async handler(args) {
    const { readProjectDirectoryTree } = await import("@/file/project-directory-tree")
    try {
      const tree = await readProjectDirectoryTree({ cwd: args.dir, limit: 200 })
      console.log(JSON.stringify(tree, null, 2))
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | undefined)?.code
      if (code === "ENOENT") {
        throw new CliInputError({
          message: local(`Directory not found: ${args.dir}`, `未找到目录：${args.dir}`),
        })
      }
      if (code === "ENOTDIR") {
        throw new CliInputError({
          message: local(`Path is not a directory: ${args.dir}`, `路径不是目录：${args.dir}`),
        })
      }
      throw error
    }
  },
})

export const FileCommand = cmd({
  command: "file",
  describe: "file system debugging utilities",
  builder: (yargs) =>
    yargs
      .command(FileReadCommand)
      .command(FileStatusCommand)
      .command(FileListCommand)
      .command(FileSearchCommand)
      .command(FileTreeCommand)
      .demandCommand(),
  async handler() {},
})

import { EOL } from "os"
import { cmd } from "../cmd"

export const RipgrepCommand = cmd({
  command: "rg",
  describe: "ripgrep debugging utilities",
  builder: (yargs) => yargs.command(TreeCommand).command(FilesCommand).command(SearchCommand).demandCommand(),
  async handler() {},
})

const TreeCommand = cmd({
  command: "tree",
  describe: "show project directory tree",
  builder: (yargs) =>
    yargs.option("limit", {
      type: "number",
    }),
  async handler(args) {
    const { readProjectDirectoryTree } = await import("../../../file/project-directory-tree")
    const { Instance } = await import("../../../project/instance")
    const { bootstrap } = await import("../../bootstrap")
    await bootstrap(process.cwd(), async () => {
      process.stdout.write((await readProjectDirectoryTree({ cwd: Instance.directory, limit: args.limit })) + EOL)
    })
  },
})

const FilesCommand = cmd({
  command: "files",
  describe: "list files using ripgrep",
  builder: (yargs) =>
    yargs
      .option("query", {
        type: "string",
        description: "Filter files by query",
      })
      .option("glob", {
        type: "string",
        description: "Glob pattern to match files",
      })
      .option("limit", {
        type: "number",
        description: "Limit number of results",
      }),
  async handler(args) {
    if (args.limit !== undefined && (!Number.isInteger(args.limit) || args.limit < 0)) {
      throw new Error(`Invalid --limit value: ${args.limit} (must be a non-negative integer)`)
    }
    const query = args.query?.trim().toLowerCase()
    const { Ripgrep } = await import("../../../file/ripgrep")
    const { Instance } = await import("../../../project/instance")
    const { bootstrap } = await import("../../bootstrap")
    await bootstrap(process.cwd(), async () => {
      const files: string[] = []
      if (args.limit !== 0) {
        for await (const file of Ripgrep.filesForHost({
          cwd: Instance.directory,
          glob: args.glob ? [args.glob] : undefined,
        })) {
          if (query && !file.replaceAll("\\", "/").toLowerCase().includes(query)) continue
          files.push(file)
          if (args.limit !== undefined && files.length >= args.limit) break
        }
      }
      if (files.length > 0) process.stdout.write(files.join(EOL) + EOL)
    })
  },
})

const SearchCommand = cmd({
  command: "search <pattern>",
  describe: "search file contents using ripgrep",
  builder: (yargs) =>
    yargs
      .positional("pattern", {
        type: "string",
        demandOption: true,
        description: "Search pattern",
      })
      .option("glob", {
        type: "array",
        description: "File glob patterns",
      })
      .option("limit", {
        type: "number",
        description: "Limit number of results",
      }),
  async handler(args) {
    const { Ripgrep } = await import("../../../file/ripgrep")
    const results = await Ripgrep.searchHost({
      cwd: process.cwd(),
      pattern: args.pattern,
      glob: args.glob as string[] | undefined,
      limit: args.limit,
    })
    process.stdout.write(JSON.stringify(results, null, 2) + EOL)
  },
})

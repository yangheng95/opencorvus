import { EOL } from "os"
import { CliInputError } from "../../error"
import { cmd } from "../cmd"

function parseRipgrepLimit(value: number | undefined, minimum: 0 | 1): number | undefined {
  if (value === undefined) return undefined
  if (!Number.isInteger(value) || value < minimum) {
    const constraint = minimum === 0 ? "a non-negative integer" : "a positive integer"
    throw new CliInputError({ message: `Invalid --limit value: ${value} (must be ${constraint})` })
  }
  return value
}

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
    const limit = parseRipgrepLimit(args.limit, 0)
    const { readProjectDirectoryTree } = await import("../../../file/project-directory-tree")
    const { Instance } = await import("../../../project/instance")
    const { bootstrap } = await import("../../bootstrap")
    await bootstrap(
      process.cwd(),
      async () => {
        process.stdout.write((await readProjectDirectoryTree({ cwd: Instance.directory, limit })) + EOL)
      },
      "runtime",
      { persistRegistration: false },
    )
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
    const limit = parseRipgrepLimit(args.limit, 0)
    const query = args.query?.trim().toLowerCase()
    const { Ripgrep } = await import("../../../file/ripgrep")
    const { Instance } = await import("../../../project/instance")
    const { bootstrap } = await import("../../bootstrap")
    await bootstrap(
      process.cwd(),
      async () => {
        const files: string[] = []
        if (limit !== 0) {
          for await (const file of Ripgrep.filesForHost({
            cwd: Instance.directory,
            glob: args.glob ? [args.glob] : undefined,
          })) {
            if (query && !file.replaceAll("\\", "/").toLowerCase().includes(query)) continue
            files.push(file)
            if (limit !== undefined && files.length >= limit) break
          }
        }
        if (files.length > 0) process.stdout.write(files.join(EOL) + EOL)
      },
      "runtime",
      { persistRegistration: false },
    )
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
    const limit = parseRipgrepLimit(args.limit, 1)
    const { Ripgrep } = await import("../../../file/ripgrep")
    const results = await Ripgrep.searchHost({
      cwd: process.cwd(),
      pattern: args.pattern,
      glob: args.glob as string[] | undefined,
      limit,
    })
    process.stdout.write(JSON.stringify(results, null, 2) + EOL)
  },
})

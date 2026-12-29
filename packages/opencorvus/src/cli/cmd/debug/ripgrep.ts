import { EOL } from "os"
import { CliValidationTypeError } from "../../error"
import { local } from "../../interactive/i18n"
import { coerceSingleString } from "../attach-options"
import { cmd } from "../cmd"

export function parseRipgrepLimit(raw: unknown, minimum: 0 | 1): number | undefined {
  if (raw === undefined) return undefined
  if (Array.isArray(raw)) {
    throw new CliValidationTypeError(local("--limit may only be specified once", "--limit 只能指定一次"))
  }
  const text =
    typeof raw === "string"
      ? raw.trim()
      : typeof raw === "number" && Number.isSafeInteger(raw)
        ? String(raw)
        : ""
  if (!/^\d+$/.test(text)) {
    throw new CliValidationTypeError(
      minimum === 0
        ? local(
            `Invalid --limit value: ${String(raw)} (must be a non-negative integer)`,
            `无效的 --limit 值：${String(raw)}（必须是非负整数）`,
          )
        : local(
            `Invalid --limit value: ${String(raw)} (must be a positive integer)`,
            `无效的 --limit 值：${String(raw)}（必须是正整数）`,
          ),
    )
  }
  const value = Number(text)
  if (!Number.isSafeInteger(value) || value < minimum) {
    throw new CliValidationTypeError(
      minimum === 0
        ? local(
            `Invalid --limit value: ${String(raw)} (must be a non-negative integer)`,
            `无效的 --limit 值：${String(raw)}（必须是非负整数）`,
          )
        : local(
            `Invalid --limit value: ${String(raw)} (must be a positive integer)`,
            `无效的 --limit 值：${String(raw)}（必须是正整数）`,
          ),
    )
  }
  return value
}

export function coerceRipgrepGlobs(raw: unknown): string[] | undefined {
  if (raw === undefined) return undefined
  const values = Array.isArray(raw) ? raw : [raw]
  if (values.length === 0) {
    throw new CliValidationTypeError(local("--glob requires a non-empty pattern", "--glob 需要一个非空模式"))
  }
  const normalized: string[] = []
  for (const item of values) {
    if (typeof item !== "string" || !item.trim()) {
      throw new CliValidationTypeError(local("--glob requires a non-empty pattern", "--glob 需要一个非空模式"))
    }
    normalized.push(item)
  }
  return normalized
}

export const RipgrepCommand = cmd({
  command: "rg",
  describe: local("ripgrep debugging utilities", "ripgrep 调试工具"),
  builder: (yargs) => yargs.command(TreeCommand).command(FilesCommand).command(SearchCommand).demandCommand(),
  async handler() {},
})

const TreeCommand = cmd({
  command: "tree",
  describe: local("show project directory tree", "显示项目目录树"),
  builder: (yargs) =>
    yargs.option("limit", {
      type: "string",
      requiresArg: true,
      coerce: (raw: unknown) => parseRipgrepLimit(raw, 0),
      description: local("Limit number of results", "限制返回结果数量"),
    }),
  async handler(args) {
    const limit = args.limit
    const { readProjectDirectoryTree } = await import("../../../file/project-directory-tree")
    const { Instance } = await import("../../../project/instance")
    const { bootstrap } = await import("../../bootstrap")
    await bootstrap(
      process.cwd(),
      async () => {
        process.stdout.write((await readProjectDirectoryTree({ cwd: Instance.directory, limit })) + EOL)
      },
      "identity",
      { persistRegistration: false },
    )
  },
})

const FilesCommand = cmd({
  command: "files",
  describe: local("list files using ripgrep", "使用 ripgrep 列出文件"),
  builder: (yargs) =>
    yargs
      .option("query", {
        type: "string",
        requiresArg: true,
        coerce: coerceSingleString("--query"),
        description: local("Filter files by query", "按关键词筛选文件"),
      })
      .option("glob", {
        type: "string",
        array: true,
        requiresArg: true,
        coerce: coerceRipgrepGlobs,
        description: local("Glob pattern to match files", "用于匹配文件的通配模式"),
      })
      .option("limit", {
        type: "string",
        requiresArg: true,
        coerce: (raw: unknown) => parseRipgrepLimit(raw, 0),
        description: local("Limit number of results", "限制返回结果数量"),
      }),
  async handler(args) {
    const limit = args.limit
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
            glob: args.glob,
          })) {
            if (query && !file.replaceAll("\\", "/").toLowerCase().includes(query)) continue
            files.push(file)
            if (limit !== undefined && files.length >= limit) break
          }
        }
        if (files.length > 0) process.stdout.write(files.join(EOL) + EOL)
      },
      "identity",
      { persistRegistration: false },
    )
  },
})

const SearchCommand = cmd({
  command: "search <pattern>",
  describe: local("search file contents using ripgrep", "使用 ripgrep 搜索文件内容"),
  builder: (yargs) =>
    yargs
      .positional("pattern", {
        type: "string",
        demandOption: true,
        description: local("Search pattern", "搜索模式"),
      })
      .option("glob", {
        type: "string",
        array: true,
        requiresArg: true,
        coerce: coerceRipgrepGlobs,
        description: local("File glob patterns", "文件通配模式"),
      })
      .option("limit", {
        type: "string",
        requiresArg: true,
        coerce: (raw: unknown) => parseRipgrepLimit(raw, 1),
        description: local("Limit number of results", "限制返回结果数量"),
      }),
  async handler(args) {
    const limit = args.limit
    const { Ripgrep } = await import("../../../file/ripgrep")
    const results = await Ripgrep.searchHost({
      cwd: process.cwd(),
      pattern: args.pattern,
      glob: args.glob,
      limit,
    })
    process.stdout.write(JSON.stringify(results, null, 2) + EOL)
  },
})

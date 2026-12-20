import { local } from "../interactive/i18n"
import { ExitCode } from "../exit"
import { commands } from "../command-info"
import type { Argv } from "yargs"
import type { Database as BunDatabase } from "bun:sqlite"
import { UI } from "../ui"
import { cmd } from "./cmd"

const QueryCommand = cmd({
  command: "$0 <query>",
  describe: local(
    "run a read-only SQL query against the OpenCorvus database",
    "在 OpenCorvus 数据库中执行只读 SQL 查询",
  ),
  builder: (yargs: Argv) => {
    return yargs
      .positional("query", {
        type: "string",
        describe: local("SQL query to execute", "要执行的 SQL 查询"),
      })
      .option("format", {
        type: "string",
        choices: ["json", "tsv"],
        default: "tsv",
        describe: local("Output format", "输出格式"),
      })
  },
  handler: async (args: { query?: string; format: string }) => {
    const { Database } = await import("../../storage/db")
    if (!args.query) throw new Error("db query requires a nonempty SQL query")
    const { Database: BunDatabase } = await import("bun:sqlite")
    const db = new BunDatabase(Database.Path(), { readonly: true })
    let result: Record<string, unknown>[] = []
    let failure: unknown
    let failed = false
    let statement: ReturnType<BunDatabase["query"]> | undefined
    try {
      statement = db.query(args.query)
      result = statement.all() as Record<string, unknown>[]
    } catch (error) {
      failed = true
      failure = error
    }
    if (statement) {
      try {
        statement.finalize()
      } catch (error) {
        failure = failed
          ? new AggregateError([failure, error], "DB query and SQLite statement finalization both failed", {
              cause: failure,
            })
          : error
        failed = true
      }
    }
    try {
      db.close(true)
    } catch (error) {
      failure = failed
        ? new AggregateError([failure, error], "DB query and SQLite connection close both failed", {
            cause: failure,
          })
        : error
      failed = true
    }
    if (failed) {
      UI.error(failure instanceof Error ? failure.message : String(failure))
      process.exitCode = ExitCode.FAILURE
      return
    }

    if (args.format === "json") {
      console.log(JSON.stringify(result, null, 2))
    } else if (result.length > 0) {
      const keys = Object.keys(result[0])
      console.log(keys.join("\t"))
      for (const row of result) {
        console.log(keys.map((key) => row[key]).join("\t"))
      }
    }
  },
})

const PathCommand = cmd({
  command: "path",
  describe: local("print the database path", "显示数据库路径"),
  handler: async () => {
    const { Database } = await import("../../storage/db")
    console.log(Database.Path())
  },
})

/** Strict DB and project scratch reset after all in-memory instances are disposed. */
const ResetCommand = cmd({
  command: "reset",
  describe: local(
    "wipe the global opencorvus SQLite DB and project scratch (worktrees, ownership markers, snapshots). DESTRUCTIVE — there is no undo.",
    "清除全局 OpenCorvus SQLite 数据库和项目临时数据（工作树、所有权标记和快照）。此操作无法撤销。",
  ),
  builder: (yargs: Argv) => {
    return yargs.option("force", {
      type: "boolean",
      default: false,
      describe: local("skip the confirmation prompt (non-interactive / CI).", "跳过确认提示（非交互模式或持续集成）。"),
    })
  },
  handler: async (args: { force: boolean }) => {
    const { Database } = await import("../../storage/db")
    const { Instance } = await import("../../project/instance")
    if (!args.force) {
      UI.error(
        local(
          "opencorvus db reset is DESTRUCTIVE — wipes DB + worktrees + ownership + snapshots.",
          "opencorvus db reset 会清除数据库、工作树、所有权标记和快照。此操作无法撤销。",
        ),
      )
      UI.error(local("Re-run with --force to proceed.", "如要继续，请加上 --force 重新运行。"))
      process.exit(ExitCode.FAILURE)
    }

    // CLI is invoked from the project directory; capture cwd BEFORE disposing
    // any active Instance so reset() can locate the project's scratch dirs.
    const projectDir = process.cwd()
    try {
      await Instance.disposeAll()
      const results = await Database.reset(projectDir)
      for (const result of results) {
        console.log(`✓ ${result.label}: ${result.path}`)
      }
      console.log("")
      console.log(
        local(
          "opencorvus db reset complete. Next process start will rebuild schema from DDL.",
          "opencorvus db reset 已完成。下次启动时将重建数据库结构。",
        ),
      )
    } catch (error) {
      process.exitCode = ExitCode.FAILURE
      throw error
    }
  },
})

const ConvergeProjectIdentitiesCommand = cmd({
  command: "converge-project-identities <worktree> <canonical-project-id>",
  describe: local(
    "atomically converge duplicate Project rows for one physical worktree",
    "以原子操作合并同一物理工作树的重复项目记录",
  ),
  builder: (yargs: Argv) => {
    return yargs
      .positional("worktree", {
        type: "string",
        demandOption: true,
        describe: local("Physical worktree shared by the duplicate Project rows", "重复项目记录共用的物理工作树"),
      })
      .positional("canonical-project-id", {
        type: "string",
        demandOption: true,
        describe: local("Existing Project ID that will remain authoritative", "要保留的现有项目标识"),
      })
      .option("force", {
        type: "boolean",
        default: false,
        describe: local("confirm the durable identity mutation", "确认永久更改项目标识"),
      })
  },
  handler: async (args: { worktree: string; canonicalProjectId: string; force: boolean }) => {
    const { Instance } = await import("../../project/instance")
    const { ProjectIdentityConvergence } = await import("../../project/identity-convergence")
    if (!args.force) {
      UI.error(local("Project identity convergence is a durable repair operation.", "合并项目标识会永久更改项目记录。"))
      UI.error(
        local(
          "Re-run with --force after reviewing the duplicate Project identities.",
          "核对重复的项目标识后，请加上 --force 重新运行。",
        ),
      )
      process.exitCode = ExitCode.FAILURE
      return
    }
    await Instance.disposeAll()
    const receipt = await ProjectIdentityConvergence.converge({
      worktree: args.worktree,
      canonicalProjectID: args.canonicalProjectId,
    })
    console.log(JSON.stringify(receipt, null, 2))
  },
})

export const DbCommand = cmd({
  ...commands.db,
  builder: (yargs: Argv) => {
    return yargs
      .command(QueryCommand)
      .command(PathCommand)
      .command(ResetCommand)
      .command(ConvergeProjectIdentitiesCommand)
      .demandCommand()
  },
  handler: () => {},
})

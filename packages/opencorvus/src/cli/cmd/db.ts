import { ExitCode } from "../exit"
import { commands } from "../command-info"
import type { Argv } from "yargs"
import type { Database as BunDatabase } from "bun:sqlite"
import { UI } from "../ui"
import { cmd } from "./cmd"

const QueryCommand = cmd({
  command: "$0 <query>",
  describe: "run a read-only SQL query against the OpenCorvus database",
  builder: (yargs: Argv) => {
    return yargs
      .positional("query", {
        type: "string",
        describe: "SQL query to execute",
      })
      .option("format", {
        type: "string",
        choices: ["json", "tsv"],
        default: "tsv",
        describe: "Output format",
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
  describe: "print the database path",
  handler: async () => {
    const { Database } = await import("../../storage/db")
    console.log(Database.Path())
  },
})

/** Strict DB and project scratch reset after all in-memory instances are disposed. */
const ResetCommand = cmd({
  command: "reset",
  describe:
    "wipe the global opencorvus SQLite DB and project scratch (worktrees, ownership markers, snapshots). DESTRUCTIVE — there is no undo.",
  builder: (yargs: Argv) => {
    return yargs.option("force", {
      type: "boolean",
      default: false,
      describe: "skip the confirmation prompt (non-interactive / CI).",
    })
  },
  handler: async (args: { force: boolean }) => {
    const { Database } = await import("../../storage/db")
    const { Instance } = await import("../../project/instance")
    if (!args.force) {
      UI.error("opencorvus db reset is DESTRUCTIVE — wipes DB + worktrees + ownership + snapshots.")
      UI.error("Re-run with --force to proceed.")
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
      console.log("opencorvus db reset complete. Next process start will rebuild schema from DDL.")
    } catch (error) {
      process.exitCode = ExitCode.FAILURE
      throw error
    }
  },
})

const ConvergeProjectIdentitiesCommand = cmd({
  command: "converge-project-identities <worktree> <canonical-project-id>",
  describe: "atomically converge duplicate Project rows for one physical worktree",
  builder: (yargs: Argv) => {
    return yargs
      .positional("worktree", {
        type: "string",
        demandOption: true,
        describe: "Physical worktree shared by the duplicate Project rows",
      })
      .positional("canonical-project-id", {
        type: "string",
        demandOption: true,
        describe: "Existing Project ID that will remain authoritative",
      })
      .option("force", {
        type: "boolean",
        default: false,
        describe: "confirm the durable identity mutation",
      })
  },
  handler: async (args: { worktree: string; canonicalProjectId: string; force: boolean }) => {
    const { Instance } = await import("../../project/instance")
    const { ProjectIdentityConvergence } = await import("../../project/identity-convergence")
    if (!args.force) {
      UI.error("Project identity convergence is a durable repair operation.")
      UI.error("Re-run with --force after reviewing the duplicate Project identities.")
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

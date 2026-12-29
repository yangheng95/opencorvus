import { local, number } from "../interactive/i18n"
import { ExitCode } from "../exit"
import { commands } from "../command-info"
import type { Argv } from "yargs"
import type { Database as BunDatabase } from "bun:sqlite"
import { UI } from "../ui"
import { CliInputError } from "../error"
import { resolveDbOutputFormat, runErrorObject, writeRunError } from "../run-error"
export { resolveDbOutputFormat } from "../run-error"
import { coerceSingleChoice } from "./attach-options"
import { cmd } from "./cmd"

const jsonOption = {
  type: "boolean",
  default: false,
  describe: local("Print the report as JSON", "以 JSON 格式输出报告"),
} as const

const MAX_SAFE_BIGINT = BigInt(Number.MAX_SAFE_INTEGER)
const MIN_SAFE_BIGINT = BigInt(Number.MIN_SAFE_INTEGER)

/** Reject trailing statements beyond one read-only SQL statement while honoring SQL lexical literals and comments. */
export function assertSingleSqlStatement(sqlText: string): void {
  let index = 0
  const length = sqlText.length
  let sawTerminator = false
  let sawStatementToken = false

  while (index < length) {
    const ch = sqlText[index]!
    const next = sqlText[index + 1]
    if (/\s/.test(ch)) {
      index++
      continue
    }
    if (ch === "-" && next === "-") {
      index += 2
      while (index < length && sqlText[index] !== "\n") index++
      continue
    }
    if (ch === "/" && next === "*") {
      index += 2
      while (index < length && !(sqlText[index] === "*" && sqlText[index + 1] === "/")) index++
      index = Math.min(length, index + 2)
      continue
    }
    if (sawTerminator) {
      throw new CliInputError({
        message: "db query accepts only a single read-only SQL statement; remove trailing statements after ';'",
      })
    }
    if (ch === ";") {
      if (sawStatementToken) sawTerminator = true
      index++
      continue
    }
    sawStatementToken = true
    if (ch === "'" || ch === '"' || ch === "`") {
      const quote = ch
      index++
      while (index < length) {
        if (sqlText[index] === quote) {
          if (sqlText[index + 1] === quote) {
            index += 2
            continue
          }
          index++
          break
        }
        index++
      }
      continue
    }
    if (ch === "[") {
      index++
      while (index < length && sqlText[index] !== "]") index++
      if (index < length) index++
      continue
    }
    index++
  }
}

export function encodeDbJsonCell(value: unknown, context?: { row: number; column: string }): unknown {
  if (typeof value === "bigint") {
    return value >= MIN_SAFE_BIGINT && value <= MAX_SAFE_BIGINT ? Number(value) : value.toString(10)
  }
  if (typeof value === "number" && !Number.isFinite(value)) {
    const location = context ? ` at row ${context.row + 1}, column "${context.column}"` : ""
    throw new CliInputError({
      message: `JSON output cannot represent non-finite number (${String(value)})${location}; use --format tsv or convert in SQL`,
    })
  }
  return value
}

/**
 * Lossless TSV cell encoding:
 * - SQL NULL -> `\N`
 * - SQL BLOB (`Uint8Array` / `Buffer`) -> `\x<lowercase-hex>`
 * - Text/numbers -> backslash, tab, CR, and LF escaped (`\\`, `\t`, `\r`, `\n`),
 *   keeping `""`, `"\\N"`, `"\\x00"`, NULL, and BLOB strictly distinguishable.
 */
export function escapeDbTsvCell(value: unknown): string {
  if (value === null || value === undefined) return "\\N"
  if (value instanceof Uint8Array) return `\\x${Buffer.from(value).toString("hex")}`
  const text = typeof value === "bigint" ? value.toString(10) : String(value)
  return text.replace(/\\/g, "\\\\").replace(/\t/g, "\\t").replace(/\r/g, "\\r").replace(/\n/g, "\\n")
}

export function formatDbQueryOutput(
  columns: readonly string[],
  rows: readonly (readonly unknown[])[],
  format: "json" | "tsv",
): string {
  if (format === "json") {
    const seen = new Set<string>()
    const duplicates = new Set<string>()
    for (const column of columns) {
      if (seen.has(column)) duplicates.add(column)
      else seen.add(column)
    }
    if (duplicates.size > 0) {
      throw new CliInputError({
        message: `JSON output cannot represent duplicate column names (${[...duplicates].join(", ")}); alias columns uniquely or use --format tsv`,
      })
    }
    const objects = rows.map((row, rowIndex) =>
      Object.fromEntries(
        columns.map((column, index) => [column, encodeDbJsonCell(row[index], { row: rowIndex, column })]),
      ),
    )
    return JSON.stringify(objects, null, 2)
  }
  if (columns.length === 0) return ""
  const lines = [columns.map(escapeDbTsvCell).join("\t")]
  for (const row of rows) {
    lines.push(columns.map((_, index) => escapeDbTsvCell(row[index])).join("\t"))
  }
  return lines.join("\n")
}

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
      .option("json", {
        type: "boolean",
        describe: jsonOption.describe,
      })
      .option("format", {
        type: "string",
        choices: ["json", "tsv"] as const,
        coerce: coerceSingleChoice(["json", "tsv"] as const, "--format"),
        describe: local("Output format", "输出格式"),
      })
  },
  handler: async (args: { query?: string; format?: string; json?: boolean }) => {
    let outputFormat: "json" | "tsv"
    try {
      outputFormat = resolveDbOutputFormat({ format: args.format, json: args.json })
    } catch (error) {
      if (error instanceof TypeError) {
        throw new CliInputError({ message: error.message }, { cause: error })
      }
      throw error
    }
    const { Database } = await import("../../storage/db")
    const raw = args.query?.trim() ?? ""
    if (!raw) throw new CliInputError({ message: "db query requires a nonempty SQL query" })
    if (/^[A-Za-z][A-Za-z0-9_-]*$/.test(raw)) {
      throw new CliInputError({
        message: `Unknown db subcommand "${raw}". Use \`opencorvus db doctor\`, \`opencorvus db repair\`, \`opencorvus db path\`, or pass a read-only SQL statement (e.g. \`opencorvus db "SELECT 1"\`).`,
      })
    }
    assertSingleSqlStatement(raw)
    const { Database: BunDatabase } = await import("bun:sqlite")
    const { acquireDatabaseGuard } = await import("../../storage/db-lifecycle")
    using guard = acquireDatabaseGuard(Database.Path(), false)
    let db: InstanceType<typeof BunDatabase>
    try {
      db = new BunDatabase(Database.Path(), { readonly: true, safeIntegers: true })
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "SQLITE_CANTOPEN") {
        throw new CliInputError(
          { message: `Database file does not exist or cannot be opened at ${Database.Path()} (SQLITE_CANTOPEN)` },
          { cause: error },
        )
      }
      throw error
    }
    let columns: string[] = []
    let rows: unknown[][] = []
    let failure: unknown
    let failed = false
    let statement: ReturnType<BunDatabase["query"]> | undefined
    try {
      statement = db.query(raw)
      columns = [...statement.columnNames]
      rows = statement.values() as unknown[][]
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
      if (failure instanceof Error && "code" in failure && failure.code === "SQLITE_ERROR") {
        throw new CliInputError({ message: `${failure.message} (SQLITE_ERROR)` }, { cause: failure })
      }
      throw failure
    }

    const output = formatDbQueryOutput(columns, rows, outputFormat)
    if (output) console.log(output)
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

const DoctorCommand = cmd({
  command: "doctor",
  describe: local("inspect database health in read-only mode", "只读检查数据库健康状况"),
  builder: (yargs: Argv) => yargs.option("json", jsonOption),
  handler: async (args: { json: boolean }) => {
    const { inspectDatabaseHealth } = await import("../../storage/db-doctor")
    const report = inspectDatabaseHealth()
    process.exitCode = ["version_ahead", "authoritative_drift", "integrity_error", "locked_or_unreadable"].includes(
      report.status,
    )
      ? ExitCode.FAILURE
      : ExitCode.OK
    if (args.json) {
      if (process.exitCode === ExitCode.FAILURE) {
        return writeRunError({
          name: "DatabaseHealthError",
          data: { ...report, message: report.errorMessage ?? local(report.recommendation.en, report.recommendation.zh) },
        })
      }
      return console.log(JSON.stringify(report, null, 2))
    }

    const status = {
      missing: local("File missing", "文件缺失"),
      healthy: local("Healthy", "正常"),
      upgrade_available: local("Upgrade available", "可以升级"),
      reconcilable_drift: local("Repairable differences", "存在可修复差异"),
      legacy_rebuild_available: local("Legacy database", "可归档重建的旧版数据库"),
      version_ahead: local("Newer database version", "数据库版本超前"),
      authoritative_drift: local("Incompatible database schema", "数据库结构不兼容"),
      integrity_error: local("Database integrity error", "数据库完整性错误"),
      locked_or_unreadable: local("Locked or unreadable", "数据库被占用或无法读取"),
    }[report.status]
    console.log(`${local("Database", "数据库")}  ${report.path}`)
    console.log(`${local("Status", "状态")}  ${status} (${report.status})`)
    console.log(`${local("Target version", "目标版本")}  v${report.targetVersion}`)
    if (report.userVersion !== undefined) {
      console.log(
        `${local("Current version", "当前版本")}  ${report.epoch} (${report.applicationId})  v${report.userVersion}  ` +
          `${local("Schema", "结构版本")} ${report.schemaVersion}  ${local("Journal", "日志模式")} ${report.journalMode}`,
      )
    }
    console.log(
      `${local("File sizes (bytes)", "文件大小（字节）")}  ${number(report.sizeBytes)}  WAL ${number(report.walSizeBytes)}  SHM ${number(report.shmSizeBytes)}`,
    )
    const backups = report.backups
    console.log(
      `${local("Backups", "备份")}  ${local("migration", "迁移")} ${number(backups.migration)}  ` +
        `${local("legacy", "旧版")} ${number(backups.legacy)}  ${local("recovery", "恢复")} ${number(backups.recovery)}`,
    )
    if (backups.latestMigrationBackup)
      console.log(local("Latest migration backup", "最近迁移备份"), backups.latestMigrationBackup)
    if (report.authoritativeDrift.length)
      console.log(local("Authoritative drift", "权威结构差异"), report.authoritativeDrift.join(", "))
    if (report.reconcilableDrift.length)
      console.log(local("Repairable drift", "可修复结构差异"), report.reconcilableDrift.join(", "))
    if (report.staleDerivedIndexes.length)
      console.log(local("Stale indexes", "过期索引"), report.staleDerivedIndexes.join(", "))
    if (report.errorMessage) console.log(report.errorCode ?? local("Error", "错误"), report.errorMessage)
    console.log(local(report.recommendation.en, report.recommendation.zh))
  },
})

const RepairCommand = cmd({
  command: "repair",
  describe: local(
    "upgrade and repair the database using the normal startup checks",
    "按启动时的检查流程升级和修复数据库",
  ),
  builder: (yargs: Argv) =>
    yargs.option("json", jsonOption).option("rebuild-fts", {
      type: "boolean",
      default: false,
      describe: local("Rebuild all full-text search indexes", "重建全部全文搜索索引"),
    }),
  handler: async (args: { json: boolean; rebuildFts: boolean }) => {
    const { Database } = await import("../../storage/db")
    const { repairDatabase } = await import("../../storage/db-doctor")
    const { extractDatabaseFailureDiagnostics } = await import("../../storage/db-errors")
    let result
    let failure: { error: unknown } | undefined
    try {
      result = repairDatabase({ rebuildFts: args.rebuildFts })
    } catch (error) {
      failure = { error }
    }
    const receipt = Database.lastSchemaReceipt()
    try {
      Database.close()
    } catch (closeError) {
      failure = {
        error: failure
          ? new AggregateError(
              [failure.error, closeError],
              `${String(failure.error)}. Database close also failed: ${String(closeError)}`,
              { cause: failure.error },
            )
          : closeError,
      }
    }
    if (failure) {
      const { error } = failure
      if (!args.json) {
        if (receipt?.backupPath) {
          UI.error(
            local("Schema change committed. Backup saved at ", "数据库结构变更已提交，备份保存在 ") +
              receipt.backupPath,
          )
        }
        throw error
      }
      process.exitCode = ExitCode.FAILURE
      const { name, data } = runErrorObject(error)
      return writeRunError({
        name,
        data: {
          ...data,
          path: Database.Path(),
          receipt,
          ...extractDatabaseFailureDiagnostics(error),
          message: data.message ?? String(error),
        },
      })
    }
    if (!result || !receipt) throw new Error("Database repair did not return a receipt")
    if (args.json) return console.log(JSON.stringify(result, null, 2))

    const none = local("none", "无")
    const action = {
      initialized: local("Initialized", "已初始化"),
      validated: local("Validated", "已校验"),
      migrated: local("Upgraded", "已升级"),
      rebuilt: local("Archived legacy database and created a new one", "旧库已归档，已创建新库"),
    }[receipt.action]
    console.log(`${local("Database", "数据库")}  ${result.path}`)
    console.log(`${local("Action", "操作")}  ${action} (${receipt.action})  v${receipt.from} → v${receipt.to}`)
    console.log(local("Backup", "备份"), receipt.backupPath ?? none)
    console.log(local("Repaired objects", "已修复对象"), receipt.reconciledSchemaObjects?.join(", ") || none)
    const rebuilt = result.rebuiltDerivedIndexes ?? receipt.rebuiltDerivedIndexes
    console.log(local("Rebuilt search indexes", "已重建的搜索索引"), rebuilt?.join(", ") || none)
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
      .command(DoctorCommand)
      .command(RepairCommand)
      .command(ResetCommand)
      .command(ConvergeProjectIdentitiesCommand)
      .demandCommand()
  },
  handler: () => {},
})

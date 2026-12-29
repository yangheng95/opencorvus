import { commands } from "../command-info"
import type { Argv } from "yargs"
import { EOL } from "os"
import type { WorkLedgerRow } from "@opencorvus-ai/transport-protocol"
import { cmd } from "./cmd"
import { local, stateLabel, number } from "../interactive/i18n"
import {
  coerceSingleString,
  parseCliBooleanLiteral,
  parseCliCursorTimestamp,
  parseCliPageLimit,
  withAttachOptions,
} from "./attach-options"

/**
 * The Work Ledger is the single unified projection of Missions, Tasks, and
 * Chat/Work sessions. One call answers "what is running, and is anything
 * waiting on me" — including `pendingInteractions`, which is the cheapest
 * signal that work is blocked on an operator decision rather than progressing.
 */
export const LedgerCommand = cmd({
  ...commands.ledger,
  builder: (yargs: Argv) => yargs.command(LedgerListCommand).command(LedgerArchiveCommand).demandCommand(),
  async handler() {},
})

const listOptions = <T>(yargs: Argv<T>) =>
  withAttachOptions(yargs, {
    dirDescribe: local(
      "filter Work Ledger rows to one project directory on the server (default: all projects)",
      "按服务端单个项目目录筛选工作账本记录（默认列出全部项目）",
    ),
  })
    .option("search", {
      type: "string",
      requiresArg: true,
      coerce: coerceSingleString("--search"),
      describe: local(
        "search titles, project context, identifiers, kinds, and Mission draft requests",
        "搜索标题、项目、标识、类型和使命草稿",
      ),
    })
    .option("limit", {
      type: "string",
      requiresArg: true,
      coerce: (raw: unknown) => parseCliPageLimit(raw, "--limit"),
      describe: local("maximum rows to return (1-200)", "返回行数上限（1 至 200）"),
    })
    .option("cursor-updated", {
      type: "string",
      requiresArg: true,
      coerce: (raw: unknown) => parseCliCursorTimestamp(raw, "--cursor-updated"),
      describe: local("nextCursor.updated from the preceding page", "上一页 nextCursor.updated"),
    })
    .option("cursor-pinned", {
      type: "string",
      requiresArg: true,
      coerce: (raw: unknown) => parseCliBooleanLiteral(raw, "--cursor-pinned"),
      describe: local("nextCursor.pinned from the preceding page (true or false)", "上一页 nextCursor.pinned（true 或 false）"),
    })
    .option("cursor-row-key", {
      type: "string",
      requiresArg: true,
      describe: local("nextCursor.rowKey from the preceding page", "上一页 nextCursor.rowKey"),
    })

export function buildWorkLedgerListQuery(
  args: {
    dir?: string
    search?: string
    limit?: number
    cursorUpdated?: number
    cursorPinned?: "true" | "false"
    cursorRowKey?: string
  },
  server: { directory: string },
) {
  return {
    directory: args.dir === undefined ? undefined : server.directory,
    search: args.search,
    limit: args.limit,
    cursorUpdated: args.cursorUpdated,
    cursorPinned: args.cursorPinned,
    cursorRowKey: args.cursorRowKey,
  }
}

const LedgerListCommand = cmd({
  command: "list",
  aliases: ["ls"],
  describe: local("list active Work Ledger rows", "列出活动工作账本记录"),
  builder: (yargs: Argv) => listOptions(yargs),
  handler: async (args) => {
    const { attach } = await import("./attach")
    const server = attach(args)
    const ledger = await server.result(
      "work ledger list",
      server.client.workLedger.list(buildWorkLedgerListQuery(args, server)),
    )

    if (args.format === "json") {
      console.log(JSON.stringify(ledger, null, 2))
      return
    }

    if (ledger.rows.length === 0) {
      console.log(local("Work Ledger is empty", "工作账本为空，可新建会话或任务。"))
      return
    }

    const lines = ledger.rows.flatMap((row) => renderLedgerRow(row))
    if (ledger.nextCursor) lines.push(EOL + cursorHint(ledger.nextCursor))
    console.log(lines.join(EOL))
  },
})

const LedgerArchiveCommand = cmd({
  command: "archive",
  describe: local("list archived Work Ledger rows", "列出已归档工作账本记录"),
  builder: (yargs: Argv) => listOptions(yargs),
  handler: async (args) => {
    const { attach } = await import("./attach")
    const server = attach(args)
    const ledger = await server.result(
      "work ledger archive",
      server.client.workLedger.listArchived(buildWorkLedgerListQuery(args, server)),
    )

    if (args.format === "json") {
      console.log(JSON.stringify(ledger, null, 2))
      return
    }

    if (ledger.rows.length === 0) {
      console.log(local("No archived Work Ledger rows", "暂无已归档的工作账本记录。"))
      return
    }

    console.log(ledger.rows.flatMap((row) => renderLedgerRow(row)).join(EOL))
    if (ledger.nextCursor) console.log(cursorHint(ledger.nextCursor))
  },
})

function cursorHint(cursor: { updated: number; pinned: boolean; rowKey: string }) {
  return (
    local("Next page · ", "下一页 · ") + JSON.stringify(cursor) + " · --cursor-updated --cursor-pinned --cursor-row-key"
  )
}

function pendingSuffix(pending: number): string {
  return pending > 0 ? local(`  ⚠ ${pending} pending interaction(s)`, `  ⚠ ${number(pending)} 项待处理`) : ""
}

export function renderLedgerRow(row: WorkLedgerRow, indent = ""): string[] {
  const pin = row.pinned ? "📌 " : ""
  switch (row.kind) {
    case "project":
      return [`${indent}${pin}${local("project", "项目")}  ${row.id}  ${row.title}`]
    case "mission": {
      const stats = local(
        `${row.taskStats.running} running / ${row.taskStats.total} tasks`,
        `${number(row.taskStats.running)} 运行中 / ${number(row.taskStats.total)} 个任务`,
      )
      const lines = [
        `${indent}${pin}${local("mission", "使命")}  ${row.missionID}  ${stateLabel(row.productPillar)}  ${stats}${pendingSuffix(
          row.pendingInteractions,
        )}  ${row.title}`,
      ]
      // Tasks nest under their Mission root in this projection; flattening them
      // would lose which Mission owns the work.
      for (const task of row.tasks) lines.push(...renderLedgerRow(task, `${indent}  `))
      return lines
    }
    case "task": {
      const cancelling = row.cancellationStatus === "none" ? "" : `  (${stateLabel(row.cancellationStatus)})`
      return [
        `${indent}${pin}${local("task", "任务")}     ${row.id}  ${stateLabel(row.activityStatus)}${cancelling}${pendingSuffix(
          row.pendingInteractions,
        )}  ${row.title}`,
      ]
    }
    case "chat":
      return [
        `${indent}${pin}${stateLabel(row.experience).padEnd(8)} ${row.id}  ${stateLabel(row.status)}  ${row.title}`,
      ]
  }
}

import { commands } from "../command-info"
import type { Argv } from "yargs"
import { EOL } from "os"
import { randomUUID } from "node:crypto"
import { cmd } from "./cmd"
import { local, number, stateLabel, language, t } from "../interactive/i18n"
import { coerceSingleString, parseCliPageLimit, withAttachOptions } from "./attach-options"
import { TaskActivityStatus } from "@/engine/model"

/**
 * Task lifecycle for hosts that drive a running server over HTTP.
 *
 * A Task is the unit of delivered work. `opencorvus run` holds a single
 * assistant conversation instead, so it can neither submit durable Tasks nor
 * observe the ones a Mission dispatched.
 */
export const TaskCommand = cmd({
  ...commands.task,
  builder: (yargs: Argv) =>
    yargs
      .command(TaskListCommand)
      .command(TaskCreateCommand)
      .command(TaskStatusCommand)
      .command(TaskBoardCommand)
      .command(TaskInteractionsCommand)
      .command(TaskArtifactsCommand)
      .command(TaskMessageCommand)
      .command(TaskCancelCommand)
      .demandCommand(),
  async handler() {},
})

const TaskListCommand = cmd({
  command: "list",
  aliases: ["ls"],
  describe: local("list Tasks in the project", "列出项目任务"),
  builder: (yargs: Argv) =>
    withAttachOptions(yargs)
      .option("search", {
        type: "string",
        requiresArg: true,
        coerce: coerceSingleString("--search"),
        describe: local("filter Tasks by title or request", "按标题或请求过滤任务"),
      })
      .option("status", {
        choices: TaskActivityStatus.options,
        describe: local("filter by activity status (running or inactive)", "按活动状态过滤（running 或 inactive）"),
      })
      .option("limit", {
        type: "string",
        requiresArg: true,
        coerce: (raw: unknown) => parseCliPageLimit(raw, "--limit", "project-task"),
        describe: local("maximum Tasks to return (1-100)", "最大返回任务数（1 至 100）"),
      }),
  handler: async (args) => {
    const { attach } = await import("./attach")
    const server = attach(args)
    // The route returns a project board: the Task rows plus the project
    // identity and a lifecycle summary. Keep all of it under --format json so a
    // caller can read the counts without a second request.
    const board = await server.result(
      "task list",
      server.client.task.list({ q: args.search, status: args.status, limit: args.limit }),
    )

    if (args.format === "json") {
      console.log(JSON.stringify(board, null, 2))
      return
    }

    if (board.tasks.length === 0) {
      console.log(local("No Tasks found", "暂无任务，可用 opencorvus task create 创建。"))
      return
    }

    const lines = board.tasks.map((entry) => {
      const { task } = entry
      // pending_interactions rides along on this projection, so a caller learns
      // a Task is blocked on an operator decision without a second request.
      const pending = entry.pending_interactions
        ? "  ⚠ " + number(entry.pending_interactions) + local(" pending", " 待处理")
        : ""
      return [task.id, stateLabel(task.status), stateLabel(task.productPillar) + pending, task.title].join("  ")
    })
    const { summary } = board
    lines.push(
      EOL +
        number(summary.total_tasks) +
        local(" total · ", " 合计 · ") +
        number(summary.running_tasks) +
        local(" running · ", " 运行中 · ") +
        number(summary.inactive_tasks) +
        local(" inactive", " 未运行"),
    )
    console.log(lines.join(EOL))
  },
})

const TaskCreateCommand = cmd({
  command: "create",
  describe: local("submit a Task", "提交任务"),
  builder: (yargs: Argv) =>
    withAttachOptions(yargs)
      .option("pillar", {
        type: "string",
        choices: ["code", "work"] as const,
        describe: local(
          "code for repository work, work for research and knowledge artifacts",
          "代码仓库使用 code，研究和知识产物使用 work",
        ),
        demandOption: true,
      })
      .option("request", {
        type: "string",
        describe: local("what the Task must deliver", "任务交付要求"),
        demandOption: true,
      })
      .option("expert-squad", {
        type: "string",
        describe: local(
          "exact manually or creator-selected Expert Squad manifest ID",
          "手选或创建者选中的专家团清单标识",
        ),
        demandOption: true,
      })
      .option("title", {
        type: "string",
        describe: local("Task title (derived from the request when omitted)", "任务标题（省略时按请求生成）"),
      })
      .option("model", {
        type: "string",
        describe: local("model to use in the format provider/model", "模型，格式为 provider/model"),
      })
      .option("priority", {
        type: "string",
        choices: ["critical", "high", "normal", "low"] as const,
        describe: local(
          "Work Ledger presentation priority; it does not grant scheduling authority",
          "工作账本展示优先级，不授予调度权限",
        ),
      })
      .option("source", {
        type: "string",
        describe: local("caller label recorded on the Task", "记录在任务上的调用者标签"),
      })
      .option("request-id", {
        type: "string",
        describe: local(
          "idempotency key; replaying it with changed facts is rejected as a conflict",
          "幂等键，相同键的请求内容必须一致",
        ),
      }),
  handler: async (args) => {
    const { attach, printAttachedResult } = await import("./attach")
    const server = attach(args)
    const accepted = await server.result(
      "task create",
      server.client.task.create({
        body: {
          productPillar: args.pillar,
          promptProfile: args.expertSquad,
          request: args.request,
          title: args.title,
          model: args.model,
          priority: args.priority,
          source: args.source,
          requestID: args.requestId,
        },
      }),
    )
    printAttachedResult(
      args.format,
      accepted,
      local("Accepted task ", "已接收任务 ") + accepted.task_id + " · " + accepted.directory,
      local("Check progress with opencorvus task status.", "使用 opencorvus task status 查询进度。"),
    )
    // HTTP 202 means the Task was admitted, not that any work happened.
  },
})

const TaskStatusCommand = cmd({
  command: "status <taskID>",
  describe: local("read one Task's activity and diagnostic status", "读取任务活动和诊断状态"),
  builder: (yargs: Argv) =>
    withAttachOptions(yargs).positional("taskID", {
      describe: local("Task ID", "任务标识"),
      type: "string",
      demandOption: true,
    }),
  handler: async (args) => {
    const { attach } = await import("./attach")
    const server = attach(args)
    const status = await server.result("task status", server.client.task.status({ taskID: args.taskID }))
    console.log(
      args.format === "json"
        ? JSON.stringify(status, null, 2)
        : [
            status.taskID,
            stateLabel(status.status),
            status.title,
            number(status.activity.running) + "/" + number(status.activity.total),
            new Date(status.time.updated).toLocaleString(language()),
          ].join("  "),
    )
  },
})

const TaskBoardCommand = cmd({
  command: "board <taskID>",
  describe: local("read the Task's Goal and Slice board", "查看任务目标和交付切片看板"),
  builder: (yargs: Argv) =>
    withAttachOptions(yargs).positional("taskID", {
      describe: local("Task ID", "任务标识"),
      type: "string",
      demandOption: true,
    }),
  handler: async (args) => {
    const { attach } = await import("./attach")
    const server = attach(args)
    const board = await server.result("task board", server.client.task.board({ taskID: args.taskID }))
    console.log(
      args.format === "json"
        ? JSON.stringify(board, null, 2)
        : [board.task.title, ...board.goals.map((g) => [g.goalID, g.goalTitle, g.deliverySliceID].join("  "))].join(
            EOL,
          ),
    )
  },
})

const TaskInteractionsCommand = cmd({
  command: "interactions <taskID>",
  describe: local("list this Task's interaction history", "列出任务交互历史"),
  builder: (yargs: Argv) =>
    withAttachOptions(yargs).positional("taskID", {
      describe: local("Task ID", "任务标识"),
      type: "string",
      demandOption: true,
    }),
  handler: async (args) => {
    const { attach } = await import("./attach")
    const server = attach(args)
    const interactions = await server.result(
      "task interactions",
      server.client.task.interactions({ taskID: args.taskID }),
    )
    console.log(
      args.format === "json"
        ? JSON.stringify(interactions, null, 2)
        : interactions
            .map((i) => stateLabel(i.status) + "  " + new Date(i.time.created).toLocaleString(language()))
            .join(EOL) || t("empty"),
    )
  },
})

const TaskArtifactsCommand = cmd({
  command: "artifacts <taskID>",
  describe: local("list the Artifacts produced across the Task's turns", "列出任务各轮的产物"),
  builder: (yargs: Argv) =>
    withAttachOptions(yargs).positional("taskID", {
      describe: local("Task ID", "任务标识"),
      type: "string",
      demandOption: true,
    }),
  handler: async (args) => {
    const { attach } = await import("./attach")
    const server = attach(args)
    const artifacts = await server.result(
      "task artifacts",
      server.client.task.turnArtifactDetails({ taskID: args.taskID, scope: "task" }),
    )
    console.log(
      args.format === "json"
        ? JSON.stringify(artifacts, null, 2)
        : artifacts
            .flatMap((r) => [
              ...r.entries.map((e) => [r.messageID, e.label, number(e.bytes)].join("  ")),
              ...r.providerErrors.map((e) => e.message),
            ])
            .join(EOL) || t("empty"),
    )
  },
})

const TaskMessageCommand = cmd({
  command: "message <taskID>",
  aliases: ["send"],
  describe: local("send ordinary operator follow-up input to a Task", "给任务追加操作员输入"),
  builder: (yargs: Argv) =>
    withAttachOptions(yargs)
      .positional("taskID", { describe: local("Task ID", "任务标识"), type: "string", demandOption: true })
      .option("text", { type: "string", describe: local("message to deliver", "要发送的消息"), demandOption: true })
      .option("request-id", {
        type: "string",
        describe: local("reuse for the same follow-up after a lost response", "响应丢失时重用相同标识"),
      })
      .option("source", {
        type: "string",
        default: "cli",
        describe: local("caller label recorded with the message", "消息调用者标签"),
      })
      .option("model", {
        type: "string",
        describe: local("model to use in the format provider/model", "模型，格式为 provider/model"),
      }),
  handler: async (args) => {
    const { attach, printAttachedResult } = await import("./attach")
    const server = attach(args)
    const result = await server.result(
      "task message",
      server.client.task.message({
        taskID: args.taskID,
        body: {
          requestID: args.requestId ?? randomUUID(),
          text: args.text,
          source: args.source,
          model: args.model,
        },
      }),
    )
    printAttachedResult(
      args.format,
      result,
      local("Delivery · ", "投递 · ") + stateLabel(result.wake_status),
      ...(result.message ? [result.message] : []),
    )
  },
})

const TaskCancelCommand = cmd({
  command: "cancel <taskID>",
  describe: local("cancel a Task", "取消任务"),
  builder: (yargs: Argv) =>
    withAttachOptions(yargs)
      .positional("taskID", { describe: local("Task ID", "任务标识"), type: "string", demandOption: true })
      .option("reason", {
        type: "string",
        describe: local("operator-visible reason recorded with the cancellation", "记录取消原因，操作员可见"),
        demandOption: true,
      }),
  handler: async (args) => {
    const { attach, printAttachedResult } = await import("./attach")
    const server = attach(args)
    const result = await server.result(
      "task cancel",
      server.client.task.cancel({ taskID: args.taskID, reason: args.reason, surface: "api" }),
    )
    printAttachedResult(args.format, result, local("Task ", "任务 ") + args.taskID + " · " + stateLabel(result.status))
  },
})

import { commands } from "../command-info"
import type { Argv } from "yargs"
import { EOL } from "os"
import { randomUUID } from "node:crypto"
import { cmd } from "./cmd"
import { UI } from "../ui"
import { withAttachOptions } from "./attach-options"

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
  describe: "list Tasks in the project",
  builder: (yargs: Argv) =>
    withAttachOptions(yargs)
      .option("search", { type: "string", describe: "filter Tasks by title or request" })
      .option("status", { type: "string", describe: "filter by activity status (running or inactive)" })
      .option("limit", { type: "number", describe: "maximum Tasks to return" }),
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
      UI.println("No Tasks found")
      return
    }

    const lines = board.tasks.map((entry) => {
      const { task } = entry
      // pending_interactions rides along on this projection, so a caller learns
      // a Task is blocked on an operator decision without a second request.
      const pending = entry.pending_interactions > 0 ? `  ⚠ ${entry.pending_interactions} pending` : ""
      return `${task.id}  ${task.status}  ${task.productPillar}${pending}  ${task.title}`
    })
    const { summary } = board
    lines.push(
      `${EOL}${summary.total_tasks} total: ${summary.running_tasks} running, ${summary.inactive_tasks} inactive`,
    )
    console.log(lines.join(EOL))
  },
})

const TaskCreateCommand = cmd({
  command: "create",
  describe: "submit a Task",
  builder: (yargs: Argv) =>
    withAttachOptions(yargs)
      .option("pillar", {
        type: "string",
        choices: ["code", "work"] as const,
        describe: "code for repository work, work for research and knowledge artifacts",
        demandOption: true,
      })
      .option("request", { type: "string", describe: "what the Task must deliver", demandOption: true })
      .option("expert-squad", {
        type: "string",
        describe: "exact manually or creator-selected Expert Squad manifest ID",
        demandOption: true,
      })
      .option("title", { type: "string", describe: "Task title (derived from the request when omitted)" })
      .option("model", { type: "string", describe: "model to use in the format provider/model" })
      .option("priority", {
        type: "string",
        choices: ["critical", "high", "normal", "low"] as const,
        describe: "Work Ledger presentation priority; it does not grant scheduling authority",
      })
      .option("source", { type: "string", describe: "caller label recorded on the Task" })
      .option("request-id", {
        type: "string",
        describe: "idempotency key; replaying it with changed facts is rejected as a conflict",
      }),
  handler: async (args) => {
    const { attach, printAttachedResult } = await import("./attach")
    const server = attach(args)
    const accepted = await server.result(
      "task create",
      server.client.task.create({
        productPillar: args.pillar,
        promptProfile: args.expertSquad,
        request: args.request,
        title: args.title,
        model: args.model,
        priority: args.priority,
        source: args.source,
        requestID: args.requestId,
      }),
    )
    printAttachedResult(
      args.format,
      accepted,
      `Accepted Task ${accepted.task_id} in ${accepted.directory}`,
      "Acceptance is not completion — poll `opencorvus task status` for current activity status.",
    )
    // HTTP 202 means the Task was admitted, not that any work happened.
  },
})

const TaskStatusCommand = cmd({
  command: "status <taskID>",
  describe: "read one Task's activity and diagnostic status",
  builder: (yargs: Argv) =>
    withAttachOptions(yargs).positional("taskID", { describe: "Task ID", type: "string", demandOption: true }),
  handler: async (args) => {
    const { attach } = await import("./attach")
    const server = attach(args)
    const status = await server.result("task status", server.client.task.status({ taskID: args.taskID }))
    console.log(JSON.stringify(status, null, 2))
  },
})

const TaskBoardCommand = cmd({
  command: "board <taskID>",
  describe: "read the Task's Goal and Slice board",
  builder: (yargs: Argv) =>
    withAttachOptions(yargs).positional("taskID", { describe: "Task ID", type: "string", demandOption: true }),
  handler: async (args) => {
    const { attach } = await import("./attach")
    const server = attach(args)
    const board = await server.result("task board", server.client.task.board({ taskID: args.taskID }))
    console.log(JSON.stringify(board, null, 2))
  },
})

const TaskInteractionsCommand = cmd({
  command: "interactions <taskID>",
  describe: "list this Task's interaction history",
  builder: (yargs: Argv) =>
    withAttachOptions(yargs).positional("taskID", { describe: "Task ID", type: "string", demandOption: true }),
  handler: async (args) => {
    const { attach } = await import("./attach")
    const server = attach(args)
    const interactions = await server.result(
      "task interactions",
      server.client.task.interactions({ taskID: args.taskID }),
    )
    console.log(JSON.stringify(interactions, null, 2))
  },
})

const TaskArtifactsCommand = cmd({
  command: "artifacts <taskID>",
  describe: "list the Artifacts produced across the Task's turns",
  builder: (yargs: Argv) =>
    withAttachOptions(yargs).positional("taskID", { describe: "Task ID", type: "string", demandOption: true }),
  handler: async (args) => {
    const { attach } = await import("./attach")
    const server = attach(args)
    const artifacts = await server.result("task artifacts", server.client.task.turnArtifactDetails({ taskID: args.taskID, scope: "task" }))
    console.log(JSON.stringify(artifacts, null, 2))
  },
})

const TaskMessageCommand = cmd({
  command: "message <taskID>",
  aliases: ["send"],
  describe: "send ordinary operator follow-up input to a Task",
  builder: (yargs: Argv) =>
    withAttachOptions(yargs)
      .positional("taskID", { describe: "Task ID", type: "string", demandOption: true })
      .option("text", { type: "string", describe: "message to deliver", demandOption: true })
      .option("request-id", { type: "string", describe: "reuse for the same follow-up after a lost response" })
      .option("source", {
        type: "string",
        default: "cli",
        describe: "caller label recorded with the message",
      })
      .option("model", { type: "string", describe: "model to use in the format provider/model" }),
  handler: async (args) => {
    const { attach, printAttachedResult } = await import("./attach")
    const server = attach(args)
    const result = await server.result(
      "task message",
      server.client.task.message({
        taskID: args.taskID,
        requestID: args.requestId ?? randomUUID(),
        text: args.text,
        source: args.source,
        model: args.model,
      }),
    )
    // `not_woken` is a normal outcome, not a transport failure — the Task was
    // already awake, or declined to reopen. Reporting it as success would
    // misrepresent what happened.
    printAttachedResult(
      args.format,
      result,
      `wake_status: ${result.wake_status}`,
      ...(result.message ? [result.message] : []),
    )
  },
})

const TaskCancelCommand = cmd({
  command: "cancel <taskID>",
  describe: "cancel a Task",
  builder: (yargs: Argv) =>
    withAttachOptions(yargs)
      .positional("taskID", { describe: "Task ID", type: "string", demandOption: true })
      .option("reason", {
        type: "string",
        describe: "operator-visible reason recorded with the cancellation",
        demandOption: true,
      }),
  handler: async (args) => {
    const { attach, printAttachedResult } = await import("./attach")
    const server = attach(args)
    const result = await server.result(
      "task cancel",
      server.client.task.cancel({ taskID: args.taskID, reason: args.reason, surface: "api" }),
    )
    printAttachedResult(args.format, result, `Task ${args.taskID}: ${result.status}`)
  },
})

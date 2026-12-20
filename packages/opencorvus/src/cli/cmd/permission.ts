import { commands } from "../command-info"
import type { Argv } from "yargs"
import { EOL } from "os"
import { cmd } from "./cmd"
import { local, stateLabel, t } from "../interactive/i18n"
import { withAttachOptions } from "./attach-options"
import { PermissionDecision } from "../../permission/decision"

/**
 * Operator authorization for hosts that drive a running server over HTTP.
 *
 * Only reachable when the project runs in `permission_mode: ask`. In the
 * default `full_access` mode no request is ever raised and `permission list`
 * stays empty — that empty result is the healthy answer, not a failure.
 */
export const PermissionCommand = cmd({
  ...commands.permission,
  builder: (yargs: Argv) =>
    yargs
      .command(PermissionListCommand)
      .command(PermissionReplyCommand)
      .command(PermissionGrantsCommand)
      .command(PermissionRevokeCommand)
      .demandCommand(),
  async handler() {},
})

const PermissionListCommand = cmd({
  command: "list",
  aliases: ["ls"],
  describe: local("list durable pending permission requests", "列出待处理的权限请求"),
  builder: (yargs: Argv) => withAttachOptions(yargs),
  handler: async (args) => {
    const { attach } = await import("./attach")
    const server = attach(args)
    const requests = await server.result("permission list", server.client.permission.list({}))

    if (args.format === "json") {
      console.log(JSON.stringify(requests, null, 2))
      return
    }

    if (requests.length === 0) {
      console.log(local("No pending permission requests", "没有待授权的请求"))
      return
    }

    const lines: string[] = []
    for (const request of requests) {
      lines.push([request.id, request.toolName, local("Session", "会话"), request.sessionID].join("  "))
      lines.push(`  ${request.summary}`)
      // `choices` is the server's authority on what this specific request
      // accepts — allow_project is withheld when the scope is not project
      // grantable, so echo it rather than the full decision enum.
      lines.push(local("Decisions · ", "可选操作 · ") + request.choices.map((v) => t(v)).join(", "))
    }
    console.log(lines.join(EOL))
  },
})

const PermissionReplyCommand = cmd({
  command: "reply <requestID>",
  describe: local("decide a pending permission request", "答复待处理的权限请求"),
  builder: (yargs: Argv) =>
    withAttachOptions(yargs)
      .positional("requestID", {
        describe: local("permission request ID from `permission list`", "permission list 返回的请求标识"),
        type: "string",
        demandOption: true,
      })
      .option("decision", {
        type: "string",
        choices: PermissionDecision.options,
        describe: local("authorization decision to commit", "提交的权限决定"),
        demandOption: true,
      })
      .option("message", {
        type: "string",
        describe: local("operator-visible reason recorded with the decision", "记录决定原因，操作员可见"),
      })
      .option("actor", {
        type: "string",
        describe: local(
          "actor identity recorded in the permission ledger (default: local-operator)",
          "权限账本中的操作者标识（默认 local-operator）",
        ),
      }),
  handler: async (args) => {
    const { attach, printAttachedResult } = await import("./attach")
    const server = attach(args)
    const resolution = await server.result(
      "permission reply",
      server.client.permission.reply({
        requestID: args.requestID,
        decision: args.decision,
        message: args.message,
        actorID: args.actor,
      }),
    )
    printAttachedResult(
      args.format,
      resolution,
      [t(resolution.decision), resolution.request.toolName, resolution.request.id].join(" · "),
    )
  },
})

const PermissionGrantsCommand = cmd({
  command: "grants",
  describe: local("list active permission grants", "列出有效授权"),
  builder: (yargs: Argv) => withAttachOptions(yargs),
  handler: async (args) => {
    const { attach } = await import("./attach")
    const server = attach(args)
    const grants = await server.result("permission grants", server.client.permission.grants({}))

    if (args.format === "json") {
      console.log(JSON.stringify(grants, null, 2))
      return
    }

    if (grants.length === 0) {
      console.log(local("No active permission grants", "当前没有有效授权"))
      return
    }

    console.log(
      grants
        .map((grant) =>
          [
            grant.id,
            grant.tool_name,
            local("Scope", "范围"),
            stateLabel(grant.decision_scope ?? "-"),
            grant.summary,
          ].join("  "),
        )
        .join(EOL),
    )
  },
})

const PermissionRevokeCommand = cmd({
  command: "revoke <grantID>",
  describe: local("revoke an active permission grant", "撤销有效授权"),
  builder: (yargs: Argv) =>
    withAttachOptions(yargs).positional("grantID", {
      describe: local("grant ID from `permission grants`", "permission grants 返回的授权标识"),
      type: "string",
      demandOption: true,
    }),
  handler: async (args) => {
    const { attach, printAttachedResult } = await import("./attach")
    const server = attach(args)
    const result = await server.result("permission revoke", server.client.permission.revoke({ grantID: args.grantID }))
    printAttachedResult(args.format, result, local("Revoked grant ", "已撤销授权 ") + args.grantID)
  },
})

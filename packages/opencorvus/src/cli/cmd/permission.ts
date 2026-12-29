import { commands } from "../command-info"
import type { Argv } from "yargs"
import { EOL } from "os"
import { cmd } from "./cmd"
import { local, stateLabel, t } from "../interactive/i18n"
import { withAttachOptions } from "./attach-options"
import { PermissionDecision } from "../../permission/decision"

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined
}

function asStringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string" && item.trim().length > 0) : []
}

function formatBoundedList(items: readonly string[], limit = 3): string {
  if (items.length <= limit) return items.join(", ")
  return `${items.slice(0, limit).join(", ")} (+${items.length - limit} ${local("more", "项")})`
}

function formatShellCommands(resource: Record<string, unknown>): string | undefined {
  const rawCommands = Array.isArray(resource.commands) ? resource.commands : []
  const prefixes = rawCommands
    .map((entry) => {
      const cmdRecord = asRecord(entry)
      if (!cmdRecord) return ""
      const exe = typeof cmdRecord.executable === "string" ? cmdRecord.executable.trim() : ""
      const sub = asStringList(cmdRecord.subcommand)
      return [exe, ...sub].filter(Boolean).join(" ")
    })
    .filter(Boolean)
  const unique = [...new Set(prefixes)]
  if (unique.length > 0) return formatBoundedList(unique)
  const workingDirectory = typeof resource.working_directory === "string" ? resource.working_directory.trim() : ""
  return workingDirectory || undefined
}

function formatNetworkTarget(resource: Record<string, unknown>): string | undefined {
  const endpoint = asRecord(resource.endpoint)
  if (endpoint && typeof endpoint.scheme === "string" && typeof endpoint.hostname === "string") {
    const port = typeof endpoint.port === "string" && endpoint.port ? `:${endpoint.port}` : ""
    return `${endpoint.scheme}://${endpoint.hostname}${port}`
  }
  if (typeof resource.origin === "string" && resource.origin.trim()) return resource.origin.trim()
  if (typeof resource.url === "string" && resource.url.trim()) {
    try {
      const parsed = new URL(resource.url.trim())
      return `${parsed.origin}${parsed.pathname}`
    } catch {
      return undefined
    }
  }
  return undefined
}

interface FormattedPermissionScope {
  target?: string
  continuingScope?: string
}

/**
 * Single authoritative human formatter for structured permission scopes.
 * Projects destination targets and reusable continuing-grant boundaries from
 * structured scope metadata while never exposing payload bodies or secrets.
 */
export function formatPermissionScopeDetails(
  scope: Record<string, unknown> | null | undefined,
  decisionScope?: string | null,
): FormattedPermissionScope {
  const scopeRecord = asRecord(scope)
  if (!scopeRecord) return {}
  const resource = asRecord(scopeRecord.resource)
  let target: string | undefined
  if (resource) {
    const scopeType = typeof resource.scope_type === "string" ? resource.scope_type : ""
    if (scopeType === "filesystem") {
      const paths = asStringList(resource.paths)
      if (paths.length > 0) target = formatBoundedList(paths)
    } else if (scopeType === "shell") {
      const commands = formatShellCommands(resource)
      const cwd = typeof resource.working_directory === "string" ? resource.working_directory.trim() : ""
      target = commands && cwd && commands !== cwd ? `${commands} @ ${cwd}` : commands ?? (cwd || undefined)
    } else if (scopeType === "network") {
      target = formatNetworkTarget(resource)
    } else {
      const action = typeof resource.action === "string" ? resource.action.trim() : ""
      const server = typeof resource.server === "string" ? resource.server.trim() : ""
      const toolName = typeof resource.tool_name === "string" ? resource.tool_name.trim() : ""
      const providerID = typeof resource.provider_id === "string" ? resource.provider_id.trim() : ""
      const explicitTarget = typeof resource.target === "string" ? resource.target.trim() : ""
      const pieces = [server, providerID, toolName, action, explicitTarget].filter(Boolean)
      if (pieces.length > 0) target = pieces.join(" · ")
    }
  }

  const grantScope = asRecord(scopeRecord.grant_scope)
  let continuingScope: string | undefined
  if (grantScope) {
    const kind = typeof grantScope.kind === "string" ? grantScope.kind : ""
    const boundary = decisionScope ? stateLabel(decisionScope) : local("Project", "项目")
    if (kind === "filesystem_workspace") {
      const root = typeof grantScope.workspace_root === "string" ? grantScope.workspace_root.trim() : ""
      const op = typeof grantScope.operation === "string" ? grantScope.operation.trim() : ""
      continuingScope = [boundary, op, root].filter(Boolean).join(" · ")
    } else if (kind === "filesystem_path") {
      const paths = asStringList(grantScope.paths)
      const op = typeof grantScope.operation === "string" ? grantScope.operation.trim() : ""
      continuingScope = [boundary, op, paths.length > 0 ? formatBoundedList(paths) : ""].filter(Boolean).join(" · ")
    } else if (kind === "shell_prefix") {
      const prefixes = asStringList(grantScope.prefixes)
      const cwd = typeof grantScope.working_directory === "string" ? grantScope.working_directory.trim() : ""
      const escalated = grantScope.sandbox_escalated === true ? local("escalated", "提权") : ""
      const prefixText = prefixes.length > 0 ? formatBoundedList(prefixes) : ""
      continuingScope = [boundary, prefixText, cwd, escalated].filter(Boolean).join(" · ")
    } else if (kind === "network_origin") {
      const origin = typeof grantScope.origin === "string" ? grantScope.origin.trim() : ""
      const op = typeof grantScope.operation === "string" ? grantScope.operation.trim() : ""
      continuingScope = [boundary, op, origin].filter(Boolean).join(" · ")
    } else if (kind === "tool_action" || kind === "tool_operation") {
      const toolName = typeof grantScope.tool_name === "string" ? grantScope.tool_name.trim() : ""
      const action = typeof grantScope.action === "string" ? grantScope.action.trim() : ""
      const mode = typeof grantScope.mode === "string" ? grantScope.mode.trim() : ""
      continuingScope = [boundary, toolName, action, mode].filter(Boolean).join(" · ")
    } else if (kind) {
      continuingScope = [boundary, kind].filter(Boolean).join(" · ")
    }
  }
  return { target, continuingScope }
}

import { classifyPermissionReplyDisposition } from "@/permission/authority-contracts"

interface PermissionReplyOutcome {
  status: "committed" | "cancelled" | "stale" | "conflict"
  exitCode: 0 | 1
  summary: string
}

export function classifyPermissionReplyOutcome(
  requestedDecision: PermissionDecision,
  resolution: {
    decision: PermissionDecision
    outcomeStatus?: "resolved" | "cancelled" | "stale"
    outcomeReason?: string
    request: { id: string; toolName: string }
  },
): PermissionReplyOutcome {
  const disposition = classifyPermissionReplyDisposition(requestedDecision, resolution)
  if (disposition === "cancelled" || disposition === "stale") {
    const label =
      disposition === "cancelled" ? local("Cancelled", "已取消") : local("Stale", "已过期")
    const base = [label, resolution.request.toolName, resolution.request.id].join(" · ")
    const reason = resolution.outcomeReason?.trim()
    return {
      status: disposition,
      exitCode: 1,
      summary: reason ? `${base} (${reason})` : base,
    }
  }
  if (disposition === "conflict") {
    const base = [
      local("Already decided", "已有生效决定"),
      `${local("committed", "已提交")}: ${t(resolution.decision)}`,
      `${local("requested", "本次请求")}: ${t(requestedDecision)}`,
      resolution.request.toolName,
      resolution.request.id,
    ].join(" · ")
    return {
      status: "conflict",
      exitCode: 1,
      summary: base,
    }
  }
  return {
    status: "committed",
    exitCode: 0,
    summary: [t(resolution.decision), resolution.request.toolName, resolution.request.id].join(" · "),
  }
}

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
      const scopeDetails = formatPermissionScopeDetails(request.scope)
      if (scopeDetails.target) {
        lines.push(`  ${local("Target · ", "目标资源 · ")}${scopeDetails.target}`)
      }
      if (request.projectGrantEligible && scopeDetails.continuingScope) {
        lines.push(`  ${local("Grant scope · ", "持续授权范围 · ")}${scopeDetails.continuingScope}`)
      }
      // `choices` is the server's authority on what this specific request
      // accepts — allow_project is withheld when the scope is not project
      // grantable, so echo it rather than the full decision enum.
      lines.push(`  ${local("Decisions · ", "可选操作 · ")}${request.choices.map((v) => t(v)).join(", ")}`)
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
    const outcome = classifyPermissionReplyOutcome(args.decision, resolution)
    printAttachedResult(
      args.format,
      { ...resolution, status: outcome.status, requestedDecision: args.decision },
      outcome.summary,
    )
    if (outcome.exitCode !== 0) process.exitCode = outcome.exitCode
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

    const lines: string[] = []
    for (const grant of grants) {
      lines.push(
        [
          grant.id,
          grant.tool_name,
          local("Scope", "范围"),
          stateLabel(grant.decision_scope ?? "-"),
          grant.summary,
        ].join("  "),
      )
      const scopeDetails = formatPermissionScopeDetails(grant.scope, grant.decision_scope)
      if (scopeDetails.continuingScope) {
        lines.push(`  ${local("Covers · ", "覆盖范围 · ")}${scopeDetails.continuingScope}`)
      }
      if (scopeDetails.target) {
        lines.push(`  ${local("Origin target · ", "原始目标 · ")}${scopeDetails.target}`)
      }
    }
    console.log(lines.join(EOL))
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

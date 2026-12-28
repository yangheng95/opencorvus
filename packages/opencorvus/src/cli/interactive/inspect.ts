import type { McpStatus } from "@opencorvus-ai/sdk"
import { runRequest } from "../cmd/run-client"
import { configForDisplay } from "../config-display"
import { local, number, t, stateLabel } from "./i18n"
import type { Workspace } from "./slash"

function connection(name: string, status: McpStatus) {
  const hint =
    status.status === "needs_auth"
      ? "/mcp auth " + name
      : status.status === "needs_client_registration"
        ? local("Configure the OAuth client in opencorvus.jsonc", "在 opencorvus.jsonc 中配置 OAuth 客户端")
        : status.status === "connected"
          ? "/mcp disconnect " + name
          : "/mcp connect " + name
  return [name, stateLabel(status.status), "error" in status && configForDisplay(status.error), hint]
    .filter(Boolean)
    .join(" · ")
}

export async function inspect(
  w: Workspace,
  name:
    | "memory"
    | "instructions"
    | "config"
    | "doctor"
    | "tasks"
    | "missions"
    | "agents"
    | "todos"
    | "ledger"
    | "files"
    | "keybindings"
    | "mcp"
    | "skills",
  args: string,
  signal: AbortSignal,
) {
  const { sdk } = w.target
  const sessionID = w.session.id
  const request = { sessionID }
  const options = { signal }
  const lines = (items: string[], hint?: string) => items.join("\n") || hint || t("empty")
  switch (name) {
    case "memory": {
      if (args && args !== "project" && args !== "user") throw new Error("/memory [project|user]")
      const doc =
        args === "user"
          ? await runRequest("global.userMemory.get", sdk.global.userMemory.get({}, options))
          : await runRequest("experimental.projectMemory.get", sdk.experimental.projectMemory.get({}, options))
      const pending = "notes" in doc ? doc.pendingChanges : doc.pendingCount
      return [
        doc.filename +
          " · " +
          local("revision ", "版本 ") +
          number(doc.revision) +
          " · " +
          local("pending ", "待处理 ") +
          number(pending),
        doc.content || t("empty"),
        ...("notes" in doc ? doc.notes.map((n) => n.content) : []),
      ].join("\n")
    }
    case "instructions": {
      const sources = await runRequest("session.instructions", sdk.session.instructions(request, options))
      return lines(
        sources.map((s) => local("Session prefix", "会话前缀") + " · " + s),
        local("No instructions loaded. Add AGENTS.md to the project.", "尚未加载指令，可在项目中添加 AGENTS.md。"),
      )
    }
    case "config": {
      const settings = await runRequest("session.config.get", sdk.session.config.get(request, options))
      Object.assign(w, settings)
      const overrides = (tree: unknown, value: unknown): unknown => {
        if (tree === "session") return value
        if (!tree || typeof tree !== "object" || !value || typeof value !== "object") return
        const fields = Object.entries(tree).flatMap(([key, origin]) => {
          const item = overrides(origin, (value as Record<string, unknown>)[key])
          return item === undefined ? [] : [[key, item]]
        })
        if (fields.length) return Object.fromEntries(fields)
      }
      return JSON.stringify(
        configForDisplay({ ...settings, sessionOverrides: overrides(settings.origin, settings.config) ?? {} }),
        null,
        2,
      )
    }
    case "doctor": {
      const { diagnose, doctorText } = await import("../execution/diagnostics")
      return doctorText(await diagnose({ target: w.target }))
    }
    case "tasks": {
      const board = await runRequest("task.list", sdk.task.list({ limit: 50 }, options))
      return lines(
        board.tasks.map(({ task, pending_interactions }) =>
          [
            task.id,
            stateLabel(task.status),
            task.title,
            number(pending_interactions) + local(" pending", " 待处理"),
          ].join(" · "),
        ),
        local("Create a task with opencorvus task create.", "使用 opencorvus task create 创建任务。"),
      )
    }
    case "missions": {
      const missions = await runRequest(
        "mission.list",
        sdk.mission.list({ directory: w.target.directory, limit: 50 }, options),
      )
      return lines(
        missions.map((m) => [m.missionID, stateLabel(m.boardLane), m.title].join(" · ")),
        local("Create a mission with opencorvus mission create.", "使用 opencorvus mission create 创建使命。"),
      )
    }
    case "agents": {
      const conversation = await runRequest("session.conversation", sdk.session.conversation(request, options))
      return lines(
        conversation.agentView.sessions
          .filter((s) => s.sessionID !== sessionID)
          .map((s) =>
            [s.agentID, s.sessionID, stateLabel(s.status ?? "unobserved"), s.errorReason].filter(Boolean).join(" · "),
          ),
      )
    }
    case "todos": {
      const todos = await runRequest("session.todo", sdk.session.todo(request, options))
      return lines(todos.map((item) => stateLabel(item.status) + " · " + item.content))
    }
    case "ledger": {
      const { renderLedgerRow } = await import("../cmd/ledger")
      const page = await runRequest("workLedger.list", sdk.workLedger.list({ limit: 50 }, options))
      return lines(page.rows.flatMap((r) => renderLedgerRow(r)))
    }
    case "files": {
      const messages = await runRequest("session.messages", sdk.session.messages(request, options))
      const paths = await runRequest("find.files", sdk.find.files({ query: args, type: "file", limit: 50 }, options))
      const attached = messages.flatMap((m) =>
        m.parts.flatMap((p) => (p.type === "file" ? [p.filename ?? p.mime] : [])),
      )
      return lines(
        [...new Set(attached.map((f) => local("Attached · ", "附件 · ") + f)), ...paths.map((f) => "@" + f)],
        t("noFiles"),
      )
    }
    case "keybindings":
      return lines(
        t("shortcuts")
          .split("\n")
          .filter((s) => s.toLowerCase().includes(args.toLowerCase())),
      )
    case "mcp": {
      if (args) {
        const [action, id, extra] = args.split(/\s+/)
        if (!id || extra || !["connect", "disconnect", "auth"].includes(action!))
          throw new Error("/mcp connect|disconnect|auth <name>")
        if (action === "auth")
          return connection(
            id,
            await runRequest("mcp.auth.authenticate", sdk.mcp.auth.authenticate({ name: id }, options)),
          )
        const ok = await runRequest(
          "mcp." + action,
          action === "connect" ? sdk.mcp.connect({ name: id }, options) : sdk.mcp.disconnect({ name: id }, options),
        )
        if (!ok) throw new Error(local("Check server settings with /config · ", "使用 /config 检查服务设置 · ") + id)
      }
      const connections = await runRequest("mcp.status", sdk.mcp.status({}, options))
      return lines(
        Object.entries(connections).map(([key, s]) => connection(key, s)),
        local("Add MCP servers in opencorvus.jsonc.", "可在 opencorvus.jsonc 中添加 MCP 服务器。"),
      )
    }
    case "skills": {
      const skills = await runRequest("app.skills", sdk.app.skills({}, options))
      if (!args) return lines(skills.map((s) => s.name + " · " + s.description))
      const mounts = await runRequest("skill.mounts", sdk.skill.mounts(request, options))
      const issues = await runRequest("skill.issues", sdk.skill.issues({}, options))
      const skill = skills.find((s) => s.name === args) ?? mounts.skills.find((s) => s.name === args)
      const grants = mounts.matrix.flatMap((row) => row.grants.filter((g) => g.name === args))
      return lines([
        args + " · " + (skill?.description ?? local("Unavailable", "不可用")),
        mounts.active_profile,
        ...grants.map((g) =>
          [
            g.agent_id,
            g.effective ? local("mounted", "已挂载") : local("unavailable", "不可用"),
            g.reason && stateLabel(g.reason),
            g.ref,
          ]
            .filter(Boolean)
            .join(" · "),
        ),
        ...issues.map((i) => i.path + " · " + i.message),
      ])
    }
  }
}

import type {
  Agent,
  Config,
  SessionConfig,
  Session,
  SessionContextResponse,
  SessionInboxView,
  UsageSummary,
  ToolPart,
} from "@opencorvus-ai/sdk"
import { Config as Configuration } from "../../config/config"
import { parseModelReference } from "../../provider/model-ref"
import { runRequest } from "../cmd/run-client"
import { manageInbox } from "../execution/inbox"
import { runErrorObject } from "../run-error"
import { configure, type Policy } from "../execution/actions"
import { isRunAgent } from "../execution/agent"
import { commandName } from "./commands"
import { exportSession } from "../execution/export"
import { sessionAgent, pickSession, type Selection } from "../execution/session"
import type { Target } from "../execution/target"
import { profiles, type Profile } from "../terminal/theme"
import { renderTool } from "../output/tools"
import { diffSections, renderDiff, unifiedDiff } from "../terminal/diff"
import type { Terminal } from "../terminal/capabilities"
import type { Choice } from "./completion"
import type { Dialogs } from "./dialogs"
import { copy } from "./editor"
import { language, local, number, percent, stateLabel, t } from "./i18n"
import { models } from "./onboarding"

export type Workspace = {
  target: Target
  session: Session
  config: Config
  origin: SessionConfig["origin"]
  agents: Agent[]
  agent: string
  /** Explicit terminal preference. The effective default lives in config. */
  modelOverride?: string
  variant?: string
  thinking: boolean
  showTodos?: boolean
  previousPreset?: "auto" | "full-access"
  branch?: string
  inbox: SessionInboxView
  context?: SessionContextResponse
  usage?: UsageSummary
  catalog: Choice[]
  last: string
}

const modes = ["ask", "workspace_auto", "full_access"] as const
const presets = ["read-only", "auto", "full-access"] as const
function unknown(id: string): never {
  throw new Error(t("unknown", { id }))
}
export function cost(usage?: UsageSummary) {
  if (!usage?.calls) return "—"
  const coverage = usage.billing.percent
  if (!coverage) return t("unpriced")
  return "$" + number(usage.costUSD, 4) + (coverage < 100 ? " (" + t("partial") + ")" : "")
}

export function policy(config: Config) {
  const preset = config.security_preset
  const resolved = preset && Configuration.resolveSecurityPreset(preset)
  const sandbox = config.sandbox?.mode ?? resolved?.sandbox.mode
  const network = config.sandbox?.allow_network ?? resolved?.sandbox.allow_network
  const permission = config.permission_mode ?? resolved?.permission_mode
  return [
    preset && stateLabel(preset),
    local("Sandbox ", "沙箱 ") + (sandbox ? stateLabel(sandbox) : t("default")),
    local("Permission ", "授权 ") + (permission ? stateLabel(permission) : t("default")),
    local("Network ", "网络 ") + (network === undefined ? t("default") : t(network ? "on" : "off")),
  ]
    .filter(Boolean)
    .join(" · ")
}
export function effectiveModel(w: Workspace) {
  if (w.modelOverride) return w.modelOverride
  const selected = sessionAgent(w.session, w.agent)!
  const agent = w.config.agent?.[selected]
  const configured = agent && "model" in agent ? agent.model : undefined
  const origins = w.origin.agent as Record<string, { model?: string }> | undefined
  if (origins?.[selected]?.model === "session") return configured
  if (w.origin.model === "session") return w.config.model
  const projected = w.agents.find((a) => a.name === selected)?.model
  return configured ?? (projected ? projected.providerID + "/" + projected.modelID : w.config.model)
}

export function identity(w: Workspace) {
  return [
    sessionAgent(w.session, w.agent),
    (effectiveModel(w) ?? "—") + (w.variant ? " (" + w.variant + ")" : ""),
    policy(w.config),
  ].join(" · ")
}
export function contextStats(report?: SessionContextResponse) {
  const composition = report?.composition
  const limit = composition?.usableLimitTokens ?? composition?.contextLimitTokens
  const pct = limit ? Math.round((composition!.totalTokens * 100) / limit) : undefined
  const cache = report?.tokens.cacheHitRatePct
  return {
    pct,
    label:
      t("context") +
      " " +
      (pct === undefined ? "—" : percent(pct)) +
      " · " +
      t("cache") +
      " " +
      (cache === undefined ? "—" : percent(cache, 1)),
  }
}
function describeContext(report: SessionContextResponse) {
  const { pct, label } = contextStats(report)
  const count = Math.max(0, Math.min(20, Math.round((pct ?? 0) / 5)))
  return [
    "█".repeat(count) + "░".repeat(20 - count) + "  " + label,
    report.composition.totalTokens.toLocaleString(language()) + " " + t("tokenCount"),
    ...report.composition.categories.map(
      (c) => t(c.key) + "  " + c.tokens.toLocaleString(language()) + "  " + percent(c.sharePct, 1),
    ),
  ].join("\n")
}

type Actions = {
  pick: Dialogs["pick"]
  terminal: Terminal & { theme?: Profile }
  busy: boolean
  print: (line: string) => void
  applyTheme: (theme: Profile) => void
  sideBusy?: boolean
  rename: (session: Session) => void
  sideChat: (session: Session, text: string) => Promise<void>
  login: () => Promise<void>
  inspect: () => ToolPart[]
  reveal: () => void
  clear: () => void
  exit: () => void
  edit: (action: "editor" | "paste" | "expand", args: string) => Promise<void>
  open: (selection: Selection) => Promise<void>
  steer: (text: string) => Promise<void>
  command: () => Promise<void>
  signal: AbortSignal
  mutationSignal?: AbortSignal
}

export async function slash(w: Workspace, raw: string, args: string, a: Actions) {
  const name = commandName(raw)
  if (!name) {
    if (a.busy) throw new Error(t("wait"))
    if (!w.catalog.some((c) => c.value === raw)) unknown("/" + raw)
    return a.command()
  }
  const { sdk } = w.target
  const sessionID = w.session.id
  const input = { sessionID }
  const mutation = a.mutationSignal ?? a.signal
  const { pick, print } = a
  const words = args.trim().split(/\s+/)
  const id = words[0]
  const idle = () => {
    if (a.busy) throw new Error(t("wait"))
  }
  switch (name) {
    case "exit":
      return a.exit()
    case "clear":
      return a.clear()
    case "help":
      return print(w.catalog.map((c) => "/" + c.value + "  " + (c.hint ?? "")).join("\n"))
    case "status":
      return print(
        [
          w.session.title + " · " + sessionID,
          w.target.directory + " · " + (w.branch ?? t("branch")),
          identity(w),
          contextStats(w.context).label,
        ].join("\n"),
      )
    case "editor":
    case "paste":
    case "expand":
      return a.edit(name, args)
    case "copy":
      if (!w.last) return print(t("empty"))
      await copy(copyText(w.last, args))
      return print(t("copied"))
    case "theme": {
      const choice =
        id ||
        (await pick(
          t("theme"),
          profiles.map((value) => ({ value, label: t(value), hint: value })),
        ))
      if (!choice) return
      const profile = profiles.find((p) => p === choice) ?? unknown(choice)
      a.applyTheme(profile)
      return print(t("theme") + " · " + t(profile))
    }
    case "todos":
    case "tasks":
    case "missions":
    case "agents":
    case "files":
    case "ledger":
    case "memory":
    case "instructions":
    case "config":
    case "doctor":
    case "keybindings":
    case "mcp":
    case "skills": {
      const { inspect } = await import("./inspect")
      return print(await inspect(w, name, args, a.signal))
    }
    case "review":
    case "init":
      idle()
      return a.command()
    case "login":
      idle()
      return a.login()
    case "btw":
      if (a.sideBusy) throw new Error(t("wait"))
      if (!args.trim()) return print(local("/btw <question>", "/btw <问题>"))
      return a.sideChat(
        await runRequest("session.createSideChat", sdk.session.createSideChat(input, { signal: mutation })),
        args,
      )
    case "rename": {
      if (!args.trim()) return print(local("/rename <title>", "/rename <标题>"))
      w.session = await runRequest(
        "session.update",
        sdk.session.update({ sessionID, body: { title: args.trim() } }, { signal: mutation }),
      )
      a.rename(w.session)
      return print(w.session.title)
    }
    case "export": {
      const format = id || "md"
      if (format !== "md" && format !== "text" && format !== "json") unknown(format)
      const path =
        args
          .trim()
          .slice(format.length)
          .trim()
          .replace(/^"(.*)"$/, "$1") || sessionID + "." + (format === "text" ? "txt" : format)
      await exportSession(w.target, sessionID, format, path, a.signal)
      return print(local("Saved ", "已保存 ") + path)
    }
    case "inspect": {
      const tools = a.inspect()
      if (!tools.length) return print(t("empty"))
      const index = id ? Number(id) - 1 : 0
      if (!Number.isInteger(index) || !tools[index]) unknown(id!)
      const items = tools.map((part, i) => ({ value: String(i + 1), label: "#" + (i + 1) + " · " + part.tool }))
      await pick(t("inspect"), id ? [items[index]!] : items, (selected, width) =>
        renderTool(tools[id ? index : selected]!, { ...a.terminal, width, expanded: true }),
      )
      return
    }
    case "thinking": {
      if (id && id !== "on" && id !== "off") unknown(id)
      const enabled = id ? id === "on" : !w.thinking
      if (enabled && !w.thinking) a.reveal()
      w.thinking = enabled
      return print(t("thinking") + " · " + t(w.thinking ? "on" : "off"))
    }
    case "steer":
      if (!args.trim()) return print(t("steerUsage"))
      if (!a.busy) print(local("Idle. Steering starts or queues a new turn.", "当前空闲，引导消息将启动新轮次或排队。"))
      return a.steer(args)
    case "queue": {
      const result = await manageInbox(sdk, w.inbox, args, !args.trim() || args.trim() === "list" ? a.signal : mutation)
      if (result.view.revision >= w.inbox.revision) w.inbox = result.view
      return print(result.message)
    }
    case "permissions": {
      if (id === "revoke" && words[1]) {
        const grantID = words[1]
        const revoked = await runRequest("permission.revoke", sdk.permission.revoke({ grantID }, { signal: mutation }))
        return print(revoked ? t("revoked", { id: grantID }) : t("unknown", { id: grantID }))
      }
      if (id && id !== "grants") unknown(args)
      const grants = await runRequest("permission.grants", sdk.permission.grants({}, { signal: a.signal }))
      return print(
        grants.map((g) => [g.id, g.tool_name, g.summary, stateLabel(g.decision_scope ?? "—")].join(" · ")).join("\n") ||
          t("empty"),
      )
    }
    case "cost": {
      const summary = (w.usage = await runRequest("session.usage", sdk.session.usage(input, { signal: a.signal })))
      return print(
        t("usage", {
          calls: summary.calls,
          tokens: summary.tokens.total.toLocaleString(language()),
          cost: cost(summary),
          coverage: summary.billing.percent === null ? "—" : percent(summary.billing.percent, 1),
        }),
      )
    }
    case "context":
      w.context = await runRequest("session.context", sdk.session.context(input, { signal: a.signal }))
      return print(describeContext(w.context))
    case "diff": {
      if (id && !["session", "workspace", "staged"].includes(id)) unknown(id)
      const sections =
        id === "workspace" || id === "staged"
          ? (
              await runRequest(
                "vcs.diff",
                sdk.vcs.diff({ mode: id === "workspace" ? "git" : "staged" }, { signal: a.signal }),
              )
            ).flatMap((f) => diffSections(f.file, f.patch ?? "", f.additions, f.deletions))
          : (await runRequest("session.diff", sdk.session.diff(input, { signal: a.signal }))).flatMap((f) =>
              diffSections(f.file, unifiedDiff(f.file, f.before, f.after), f.additions, f.deletions),
            )
      if (!sections.length) return print(t("noFiles"))
      await pick(
        t("reviewDiff"),
        sections.map(({ label }, i) => ({ value: String(i), label })),
        (i, width) => renderDiff(sections[i]!.patch, { ...a.terminal, width, limit: Infinity }),
      )
      return
    }
    case "effort": {
      const current = effectiveModel(w)
      const choice = (await models(sdk, a.signal)).find((c) => c.value === current) ?? unknown(current ?? "—")
      const value =
        id ||
        (await pick(t("variant"), [
          { value: "default", label: t("default") },
          ...choice.variants.map((value) => ({ value })),
        ]))
      if (value === undefined) return
      if (value !== "default" && !choice.variants.includes(value)) unknown(value)
      w.variant = value === "default" ? undefined : value
      return print(identity(w))
    }
    case "model": {
      const choices = await models(sdk, a.signal)
      const value = id || (await pick(t("selectModel"), [{ value: "default", label: t("default") }, ...choices]))
      if (value === "default") {
        w.modelOverride = undefined
        w.variant = undefined
        return print(identity(w))
      }
      if (!value) return
      const choice = choices.find((c) => c.value === value) ?? unknown(value)
      const variant =
        !id && choice.variants.length
          ? await pick(t("variant"), [
              { value: "", label: t("default") },
              ...choice.variants.map((value) => ({ value })),
            ])
          : (words[1] ?? "")
      if (variant === undefined) return
      if (variant && !choice.variants.includes(variant)) unknown(variant)
      w.modelOverride = value
      w.variant = variant || undefined
      return print(identity(w))
    }
    case "agent": {
      const bound = sessionAgent(w.session)
      if (bound) {
        w.agent = bound
        return print(identity(w))
      }
      w.agents = await runRequest("app.agents", sdk.app.agents({}, { signal: a.signal }))
      const agents = w.agents.filter((agent) => !agent.hidden && isRunAgent(agent.name))
      const selected =
        id ||
        (await pick(
          t("selectAgent"),
          agents.map((agent) => ({ value: agent.name, hint: agent.description })),
        ))
      if (!selected) return
      w.agent = agents.find((item) => item.name === selected)?.name ?? unknown(selected)
      return print(identity(w))
    }
    case "plan":
    case "mode": {
      idle()
      if (name === "plan" && id && id !== "on" && id !== "off") unknown(id)
      const planning = w.config.security_preset === "read-only"
      if (name === "plan" && id === "off" && !planning) return print(policy(w.config))
      const selected =
        name === "plan"
          ? id === "on" || (!id && !planning)
            ? "read-only"
            : planning
              ? (w.previousPreset ?? "auto")
              : (w.config.security_preset ?? "auto")
          : id ||
            (await pick(
              t("selectMode"),
              [...presets, ...modes].map((value) => ({ value })),
            ))
      if (!selected) return
      const overlay: Policy = {
        preset: presets.find((v) => v === selected),
        permissionMode: modes.find((v) => v === selected),
      }
      if (!overlay.preset && !overlay.permissionMode) unknown(selected)
      const previous = w.config.security_preset
      const updated = await configure(sdk, sessionID, overlay, mutation)
      if (updated && selected === "read-only" && previous && previous !== "read-only") w.previousPreset = previous
      if (updated) Object.assign(w, updated)
      return print(t("policy") + " · " + policy(w.config))
    }
    case "compact": {
      idle()
      const model = effectiveModel(w)
      if (!model) throw new Error(t("missing", { id: "—" }))
      const context = () => runRequest("session.context", sdk.session.context(input, { signal: a.signal }))
      const before = (await context()).composition.totalTokens
      const summarized = await runRequest(
        "session.summarize",
        sdk.session.summarize(
          { ...input, ...parseModelReference(model), focus: args || undefined },
          { signal: mutation },
        ),
      )
      if (!summarized) throw new Error(t("compactFailed"))
      w.context = await context()
      const after = w.context.composition.totalTokens
      const delta = before
        ? ((after - before) / before).toLocaleString(language(), {
            style: "percent",
            signDisplay: "exceptZero",
            maximumFractionDigits: 2,
          })
        : "—"
      return print(
        t("compressed", {
          before: before.toLocaleString(language()),
          after: after.toLocaleString(language()),
          delta,
        }),
      )
    }
    case "new":
      idle()
      return a.open({})
    case "fork":
      idle()
      return a.open({
        session: sessionID,
        fork: true,
        worktree: words.includes("--worktree"),
        title: words.filter((word) => word !== "--worktree").join(" ") || undefined,
      })
    case "resume": {
      idle()
      if (id) return a.open({ session: id })
      const item = await pickSession(w.target, false, a.signal, pick, (title) => pick(title, [], undefined, (q) => [q]))
      if (item) await a.open({ session: item.id })
      return
    }
    case "rewind": {
      idle()
      const targetMessageID =
        id ||
        (await pick(
          t("selectMessage"),
          (await runRequest("session.messages", sdk.session.messages(input, { signal: a.signal })))
            .reverse()
            .map((m) => ({
              value: m.info.id,
              label:
                t(m.info.role) +
                " · " +
                m.parts
                  .flatMap((p) => (p.type === "text" ? [p.text] : []))
                  .join(" ")
                  .slice(0, 100),
              hint: m.info.id,
            })),
        ))
      if (!targetMessageID) return
      const params = { sessionID, targetMessageID }
      for (;;) {
        const preview = await runRequest(
          "session.rewind",
          sdk.session.rewind({ ...params, applyFiles: false, forkConversation: false }, { signal: a.signal }),
        )
        const action = await pick(
          t("confirmRewind", { id: targetMessageID }),
          [
            { value: "cancel", label: t("cancel") },
            { value: "both", label: t("restore") },
            { value: "fork", label: t("forkOnly") },
            { value: "files", label: t("filesOnly") },
          ],
          [t("preview", { count: preview.messagesAfterTarget }), preview.affectedFiles.join("\n") || t("noFiles")].join(
            "\n",
          ),
        )
        if (!action || action === "cancel") return
        const applyFiles = action === "both" || action === "files"
        let applied
        try {
          applied = await runRequest(
            "session.rewind",
            sdk.session.rewind(
              {
                ...params,
                applyFiles,
                forkConversation: action === "both" || action === "fork",
                expectedPreviewToken: preview.previewToken,
              },
              { signal: mutation },
            ),
          )
        } catch (error) {
          const conflict = runErrorObject(error)
          if (conflict.name !== "RewindPreviewStaleError" || conflict.data.statusCode !== 409) throw error
          print(t("stale"))
          continue
        }
        if (applied.skippedFiles?.length) print(t("skipped", { files: applied.skippedFiles.join(", ") }))
        if (applyFiles) print(t(applied.filesReverted ? "restored" : "unchanged"))
        if (applied.forkedSession) await a.open({ session: applied.forkedSession.id })
        return
      }
    }
    default: {
      const unhandled: never = name
      return unknown(unhandled)
    }
  }
}

export function nextPreset(w: Pick<Workspace, "config">) {
  const index = presets.findIndex((m) => m === w.config.security_preset)
  return presets[(index + 1) % presets.length]!
}

export function copyText(last: string, args: string) {
  if (!args.trim()) return last
  const match = /^code(?:\s+([1-9]\d*))?$/.exec(args.trim()) ?? unknown(args)
  const blocks: string[] = []
  let fence: string | undefined
  let lines: string[] = []
  for (const line of last.split(/\r?\n/)) {
    if (!fence) {
      fence = /^ {0,3}(```+|~~~+)/.exec(line)?.[1]
      continue
    }
    const close = /^ {0,3}(```+|~~~+)\s*$/.exec(line)?.[1]
    if (close?.startsWith(fence)) {
      blocks.push(lines.join("\n"))
      fence = undefined
      lines = []
    } else lines.push(line)
  }
  return (match[1] ? blocks[Number(match[1]) - 1] : blocks.at(-1)) ?? unknown(args)
}

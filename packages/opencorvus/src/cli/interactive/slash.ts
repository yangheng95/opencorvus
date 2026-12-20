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
import { parseModelReference } from "../../provider/model-ref"
import { runRequest } from "../cmd/run-client"
import { manageInbox } from "../execution/inbox"
import { runErrorObject } from "../run-error"
import { configure, type Policy } from "../execution/actions"
import { isRunAgent } from "../execution/agent"
import { candidates, type Selection } from "../execution/session"
import type { Target } from "../execution/target"
import { profiles, type Profile } from "../terminal/theme"
import { renderTool } from "../output/tools"
import { diffSections, renderDiff, unifiedDiff } from "../terminal/diff"
import type { Terminal } from "../terminal/capabilities"
import type { Choice } from "./completion"
import type { Dialogs } from "./dialogs"
import { copy } from "./editor"
import { language, t } from "./i18n"
import { models } from "./onboarding"

export type Workspace = {
  target: Target
  session: Session
  config: Config
  origin: SessionConfig["origin"]
  agents: Agent[]
  agent: string
  /** Explicit override for this session only. The effective default lives in config. */
  modelOverride?: string
  variant?: string
  thinking: boolean
  showTodos?: boolean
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
  return "$" + usage.costUSD.toFixed(4) + (coverage < 100 ? " (" + t("partial") + ")" : "")
}

export function policy(config: Config) {
  return (
    [config.security_preset, config.permission_mode, config.sandbox?.mode].filter(Boolean).join("/") || t("default")
  )
}
export function effectiveModel(w: Workspace) {
  if (w.modelOverride) return w.modelOverride
  const agent = w.config.agent?.[w.agent]
  const configured = agent && "model" in agent ? agent.model : undefined
  const origins = w.origin.agent as Record<string, { model?: string }> | undefined
  if (origins?.[w.agent]?.model === "session") return configured
  if (w.origin.model === "session") return w.config.model
  const projected = w.agents.find((a) => a.name === w.agent)?.model
  return configured ?? (projected ? projected.providerID + "/" + projected.modelID : w.config.model)
}

export function identity(w: Workspace) {
  return [w.agent, (effectiveModel(w) ?? "—") + (w.variant ? " (" + w.variant + ")" : ""), policy(w.config)].join(" · ")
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
      (pct === undefined ? "—" : pct + "%") +
      " · " +
      t("cache") +
      " " +
      (cache === undefined ? "—" : cache.toFixed(1) + "%"),
  }
}
function describeContext(report: SessionContextResponse) {
  const { pct, label } = contextStats(report)
  const count = Math.max(0, Math.min(20, Math.round((pct ?? 0) / 5)))
  return [
    "█".repeat(count) + "░".repeat(20 - count) + "  " + label,
    report.composition.totalTokens.toLocaleString(language()) + " " + t("tokenCount"),
    ...report.composition.categories.map(
      (c) => t(c.key) + "  " + c.tokens.toLocaleString(language()) + "  " + c.sharePct.toFixed(1) + "%",
    ),
  ].join("\n")
}

type Actions = {
  pick: Dialogs["pick"]
  terminal: Terminal & { theme?: Profile }
  busy: boolean
  print: (line: string) => void
  applyTheme: (theme: Profile) => void
  hasTodos: boolean
  inspect: () => ToolPart[]
  reveal: () => void
  clear: () => void
  exit: () => void
  edit: (action: "editor" | "paste" | "expand", args: string) => Promise<void>
  open: (selection: Selection) => Promise<void>
  steer: (text: string) => Promise<void>
  command: () => Promise<void>
  signal: AbortSignal
}

export async function slash(w: Workspace, name: string, args: string, a: Actions) {
  const { sdk } = w.target
  const sessionID = w.session.id
  const input = { sessionID }
  const { pick, print } = a
  const words = args.trim().split(/\s+/)
  const id = words[0]
  const idle = () => {
    if (a.busy) throw new Error(t("wait"))
  }
  switch (name) {
    case "exit":
    case "quit":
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
      await copy(w.last)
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
      w.showTodos = !(w.showTodos ?? a.hasTodos)
      return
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
      return a.steer(args)
    case "queue": {
      const result = await manageInbox(sdk, w.inbox, args, a.signal)
      if (result.view.revision >= w.inbox.revision) w.inbox = result.view
      return print(result.message)
    }
    case "permissions": {
      if (id === "revoke" && words[1]) {
        const grantID = words[1]
        const revoked = await runRequest("permission.revoke", sdk.permission.revoke({ grantID }))
        return print(revoked ? t("revoked", { id: grantID }) : t("unknown", { id: grantID }))
      }
      if (id && id !== "grants") unknown(args)
      const grants = await runRequest("permission.grants", sdk.permission.grants())
      return print(
        grants.map((g) => [g.id, g.tool_name, g.summary, g.decision_scope].join(" · ")).join("\n") || t("empty"),
      )
    }
    case "cost": {
      const summary = (w.usage = await runRequest("session.usage", sdk.session.usage(input)))
      return print(
        t("usage", {
          calls: summary.calls,
          tokens: summary.tokens.total.toLocaleString(language()),
          cost: cost(summary),
          coverage: summary.billing.percent === null ? "—" : summary.billing.percent.toFixed(1) + "%",
        }),
      )
    }
    case "context":
      w.context = await runRequest("session.context", sdk.session.context(input))
      return print(describeContext(w.context))
    case "diff": {
      if (id && !["session", "workspace", "staged"].includes(id)) unknown(id)
      const sections =
        id === "workspace" || id === "staged"
          ? (await runRequest("vcs.diff", sdk.vcs.diff({ mode: id === "workspace" ? "git" : "staged" }))).flatMap((f) =>
              diffSections(f.file, f.patch ?? "", f.additions, f.deletions),
            )
          : (await runRequest("session.diff", sdk.session.diff(input))).flatMap((f) =>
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
    case "mcp": {
      const connections = await runRequest("mcp.status", sdk.mcp.status())
      return print(
        Object.entries(connections)
          .map(([key, item]) => key + " · " + item.status)
          .join("\n") || t("empty"),
      )
    }
    case "skills": {
      const skills = await runRequest("app.skills", sdk.app.skills())
      return print(skills.map((s) => s.name + " · " + s.description).join("\n") || t("empty"))
    }
    case "model": {
      const choices = await models(sdk)
      const value = id || (await pick(t("selectModel"), choices))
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
      w.agents = await runRequest("app.agents", sdk.app.agents())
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
    case "mode": {
      idle()
      const selected =
        id ||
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
      const updated = await configure(sdk, sessionID, overlay, a.signal)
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
          { signal: a.signal },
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
      const session =
        id ||
        (await pick(
          t("selectSession"),
          (await candidates(w.target)).map((s) => ({ value: s.id, label: s.title, hint: s.id })),
        ))
      if (session) await a.open({ session })
      return
    }
    case "rewind": {
      idle()
      const targetMessageID =
        id ||
        (await pick(
          t("selectMessage"),
          (await runRequest("session.messages", sdk.session.messages(input))).reverse().map((m) => ({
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
              { signal: a.signal },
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
    default:
      idle()
      if (!w.catalog.some((c) => c.value === name)) unknown("/" + name)
      return a.command()
  }
}

export function nextMode(w: Workspace) {
  const index = modes.findIndex((m) => m === w.config.permission_mode)
  return modes[(index + 1) % modes.length]!
}

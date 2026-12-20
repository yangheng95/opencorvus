import type { Config, Session, SessionContextResponse, SessionInboxView, UsageSummary } from "@opencorvus-ai/sdk"
import { parseModelReference } from "../../provider/model-ref"
import { runRequest } from "../cmd/run-client"
import { configure, type Policy } from "../execution/actions"
import { isRunAgent } from "../execution/agent"
import { candidates, type Selection } from "../execution/session"
import type { Target } from "../execution/target"
import { renderDiff, unifiedDiff } from "../terminal/diff"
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
  agent: string
  /** Explicit override for this session only. The effective default lives in config. */
  modelOverride?: string
  variant?: string
  thinking: boolean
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
export function identity(w: Workspace) {
  return [w.agent, (w.modelOverride ?? w.config.model ?? "—") + (w.variant ? " (" + w.variant + ")" : ""), policy(w.config)].join(" · ")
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
  terminal: Terminal
  busy: boolean
  print: (line: string) => void
  diff: (block: string) => void
  clear: () => void
  exit: () => void
  edit: () => Promise<void>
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
      return a.edit()
    case "copy":
      if (!w.last) return print(t("empty"))
      await copy(w.last)
      return print(t("copied"))
    case "thinking":
      if (id && id !== "on" && id !== "off") unknown(id)
      w.thinking = id ? id === "on" : !w.thinking
      return print(t("thinking") + " · " + t(w.thinking ? "on" : "off"))
    case "steer":
      if (!args.trim()) return print("/steer <msg>")
      return a.steer(args)
    case "queue": {
      if (id === "clear") {
        const result = await runRequest("session.inbox.clear", sdk.session.inbox.clear(input))
        if (result.view.revision >= w.inbox.revision) w.inbox = result.view
        return print(t("cleared", { count: result.removedCount }))
      }
      if (id && id !== "list") unknown(id)
      const view = await runRequest("session.inbox.get", sdk.session.inbox.get(input))
      if (view.revision >= w.inbox.revision) w.inbox = view
      return print(
        [...view.nextStep, ...view.nextTurn]
          .map((item) => item.lane + " · " + item.id + " · " + item.textPreview)
          .join("\n") || t("empty"),
      )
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
      const patches =
        id === "workspace" || id === "staged"
          ? (await runRequest("vcs.diff", sdk.vcs.diff({ mode: id === "workspace" ? "git" : "staged" }))).map(
              (f) => f.patch || f.file + " +" + f.additions + " -" + f.deletions,
            )
          : (await runRequest("session.diff", sdk.session.diff(input))).map((f) =>
              unifiedDiff(f.file, f.before, f.after),
            )
      if (!patches.length) return print(t("noFiles"))
      for (const patch of patches) a.diff(renderDiff(patch, { ...a.terminal, limit: Infinity }))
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
      const agents = (await runRequest("app.agents", sdk.app.agents())).filter((agent) => !agent.hidden && isRunAgent(agent.name))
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
      if (updated) w.config = updated.config
      return print(t("policy") + " · " + policy(w.config))
    }
    case "compact": {
      idle()
      const model = w.modelOverride ?? w.config.model
      if (!model) throw new Error(t("missing", { id: "—" }))
      await runRequest(
        "session.summarize",
        sdk.session.summarize({ ...input, ...parseModelReference(model), focus: args || undefined }),
      )
      return print(t("compressed"))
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
      const preview = await runRequest(
        "session.rewind",
        sdk.session.rewind({ ...params, applyFiles: false, forkConversation: false }),
      )
      const confirm = await pick(
        t("confirmRewind", { id: targetMessageID }),
        [
          { value: "cancel", label: t("cancel") },
          { value: "restore", label: t("restore") },
        ],
        [t("preview", { count: preview.messagesAfterTarget }), preview.affectedFiles.join("\n") || t("noFiles")].join(
          "\n",
        ),
      )
      if (confirm !== "restore") return
      const applied = await runRequest(
        "session.rewind",
        sdk.session.rewind({ ...params, applyFiles: true, forkConversation: true }),
      )
      if (applied.skippedFiles?.length) print(t("error", { message: applied.skippedFiles.join(", ") }))
      if (applied.forkedSession) await a.open({ session: applied.forkedSession.id })
      return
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

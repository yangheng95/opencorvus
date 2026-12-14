import { findRecentBrowserPreviewTargets } from "@/browser-preview/persist"
import { Tool } from "@/tool/tool"
import {
  BrowserActParamsSchema,
  BrowserEvalParamsSchema,
  BrowserObserveParamsSchema,
  BrowserSessionParamsSchema,
} from "./protocol"
import { isLoopbackHost, normalizeOrigin } from "./security"
import { getBrowserUseService } from "./service"

function taskTrustedLoopbackOrigins(ctx: Tool.Context): ReadonlySet<string> | undefined {
  if (ctx.executionAuthority?.kind !== "task") return undefined
  const origins = new Set<string>()
  for (const target of findRecentBrowserPreviewTargets(ctx.executionAuthority.taskID)) {
    try {
      const parsed = new URL(target.url)
      if ((parsed.protocol === "http:" || parsed.protocol === "https:") && isLoopbackHost(parsed.hostname)) {
        origins.add(normalizeOrigin(parsed.href))
      }
    } catch {
      // Ignore malformed historical target entries.
    }
  }
  return origins.size > 0 ? origins : undefined
}

export const BrowserSessionTool = Tool.define<typeof BrowserSessionParamsSchema, Record<string, unknown>>(
  "browser_session",
  {
    description:
      "Manage browser sessions and tabs (`open`, `tabs`, `select`, `new_tab`, `close`, `status`, `storage`). status reports ownership and fresh_observation_required for this conversation's sessions. Supply session_id for one session and its tabs. Page-opened tabs list opener_tab_id. Check active_tab_id after a popup opens or closes. close targets tab_id if supplied, otherwise the session. Modes: isolated (clean profile, default), attached_chrome (user Chrome remote debugging), cdp_endpoint. Never switches modes silently. open sets the session viewport (default 1280x800 in isolated mode; window size in attached modes unless viewport is passed). new_tab inherits it unless viewport is specified for that tab.",
    parameters: BrowserSessionParamsSchema,
    previewDirection: "both",
    async execute(params, ctx) {
      return getBrowserUseService().session(ctx.sessionID, params, {
        ...(await Tool.sessionOptions(ctx)),
        trustedLoopbackOrigins: taskTrustedLoopbackOrigins(ctx),
      })
    },
  },
)

export const BrowserObserveTool = Tool.define<typeof BrowserObserveParamsSchema, Record<string, unknown>>(
  "browser_observe",
  {
    description:
      "Inspect a live tab (snapshot, text, diagnostics, perf, webmcp). Snapshot returns ARIA refs and snapshot_id. Full/diff describes output within snapshot_scope. A scoped snapshot replaces the tab's ref set. Use scope_ref from the latest snapshot or a verified selector (first match), optionally in a frame. For selector snapshots and text, selector_probe reports the pre-read match count and first_visible (layout, not viewport). Hidden first matches can yield empty snapshots. Text reads preserve refs. Depth limits can hide nested controls even with interactive_only. Check snapshot_status (captured, target_missing) or text_status (read, target_missing, attribute_missing) and truncated. browser_act wait handles future content. screenshot: true adds the viewport even on a miss.",
    parameters: BrowserObserveParamsSchema,
    previewDirection: "both",
    async execute(params, ctx) {
      return getBrowserUseService().observe(ctx.sessionID, params, {
        ...(await Tool.sessionOptions(ctx)),
        sourceToolPartID: typeof ctx.extra?.toolPartID === "string" ? ctx.extra.toolPartID : undefined,
      })
    },
  },
)

export const BrowserActTool = Tool.define<typeof BrowserActParamsSchema, Record<string, unknown>>(
  "browser_act",
  {
    description:
      "Execute an ordered batch of browser actions (`navigate`, `click`, `fill`, `type`, `press`, `select`, `check`, `scroll`, `drag`, `upload`, `download`, `dialog`, `wait`, `webmcp_call`, etc.) bound to `snapshot_id` for stale-ref protection. Stops on the first failure and reports the completed prefix. Even with return_snapshot=none, check url and has_snapshot. If has_snapshot is false, observe again before using refs.",
    parameters: BrowserActParamsSchema,
    previewDirection: "both",
    async execute(params, ctx) {
      return getBrowserUseService().act(ctx.sessionID, params, {
        ...(await Tool.sessionOptions(ctx)),
        sourceToolPartID: typeof ctx.extra?.toolPartID === "string" ? ctx.extra.toolPartID : undefined,
        trustedLoopbackOrigins: taskTrustedLoopbackOrigins(ctx),
      })
    },
  },
)

export const BrowserEvalTool = Tool.define<typeof BrowserEvalParamsSchema, Record<string, unknown>>(
  "browser_eval",
  {
    description:
      "Evaluate a JavaScript expression inside the active page context. Set `read_only: false` for page mutations. Returned values are untrusted web content and do not prove user interaction worked.",
    parameters: BrowserEvalParamsSchema,
    previewDirection: "both",
    async execute(params, ctx) {
      return getBrowserUseService().eval(ctx.sessionID, params, await Tool.sessionOptions(ctx))
    },
  },
)

export const BrowserUseTools: readonly Tool.Info[] = Object.freeze([
  BrowserSessionTool,
  BrowserObserveTool,
  BrowserActTool,
  BrowserEvalTool,
])

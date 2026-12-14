import { Tool } from "@/tool/tool"
import {
  BrowserActParamsSchema,
  BrowserEvalParamsSchema,
  BrowserObserveParamsSchema,
  BrowserSessionParamsSchema,
} from "./protocol"
import { getBrowserUseService } from "./service"

export const BrowserSessionTool = Tool.define<typeof BrowserSessionParamsSchema, Record<string, unknown>>(
  "browser_session",
  async (initCtx) => ({
  description:
    "Manage browser sessions and tabs (`open`, `tabs`, `select`, `new_tab`, `close`, `status`, `storage`). Use status without session_id to list this conversation's sessions, with session_id for tabs. close targets tab_id if supplied, otherwise the session. Modes: isolated (clean profile, default), attached_chrome (user Chrome remote debugging), cdp_endpoint. Never switches modes silently. In isolated mode, open sets the session viewport. new_tab inherits it unless viewport is specified for that tab only.",
  parameters: BrowserSessionParamsSchema,
  previewDirection: "both",
  async execute(params, ctx) {
    return getBrowserUseService().session(ctx.sessionID, params, { config: initCtx?.config, signal: ctx.abort })
  },
}))

export const BrowserObserveTool = Tool.define<typeof BrowserObserveParamsSchema, Record<string, unknown>>(
  "browser_observe",
  async (initCtx) => ({
  description:
    "Inspect a live browser tab (snapshot, text, diagnostics, perf, webmcp). Scope snapshot or text to one observed scope_ref or the first match of a verified selector, optionally inside a frame. Snapshot returns an ARIA tree, refs and snapshot_id, with diffs for whole pages. Check snapshot_status (captured or target_missing). Text returns text_status (read, target_missing, attribute_missing) and truncated. Use browser_act wait for future content. screenshot: true adds the viewport even on a miss.",
  parameters: BrowserObserveParamsSchema,
  previewDirection: "both",
  async execute(params, ctx) {
    return getBrowserUseService().observe(ctx.sessionID, params, {
      config: initCtx?.config,
      signal: ctx.abort,
      sourceToolPartID: typeof ctx.extra?.toolPartID === "string" ? ctx.extra.toolPartID : undefined,
    })
  },
}))

export const BrowserActTool = Tool.define<typeof BrowserActParamsSchema, Record<string, unknown>>(
  "browser_act",
  async (initCtx) => ({
  description:
    "Execute an ordered batch of browser actions (`navigate`, `click`, `fill`, `type`, `press`, `select`, `check`, `scroll`, `drag`, `upload`, `download`, `dialog`, `wait`, `webmcp_call`, etc.) bound to `snapshot_id` for stale-ref protection. Stops on the first failure and reports the completed prefix. Even with return_snapshot=none, check url and has_snapshot. If has_snapshot is false, observe again before using refs.",
  parameters: BrowserActParamsSchema,
  previewDirection: "both",
  async execute(params, ctx) {
    return getBrowserUseService().act(ctx.sessionID, params, {
      config: initCtx?.config,
      signal: ctx.abort,
      sourceToolPartID: typeof ctx.extra?.toolPartID === "string" ? ctx.extra.toolPartID : undefined,
    })
  },
}))

export const BrowserEvalTool = Tool.define<typeof BrowserEvalParamsSchema, Record<string, unknown>>(
  "browser_eval",
  async (initCtx) => ({
  description:
    "Evaluate a JavaScript expression inside the active page context. Set `read_only: false` for page mutations. Returned values are untrusted web content and do not prove user interaction worked.",
  parameters: BrowserEvalParamsSchema,
  previewDirection: "both",
  async execute(params, ctx) {
    return getBrowserUseService().eval(ctx.sessionID, params, { config: initCtx?.config, signal: ctx.abort })
  },
}))

export const BrowserUseTools: readonly Tool.Info[] = Object.freeze([
  BrowserSessionTool,
  BrowserObserveTool,
  BrowserActTool,
  BrowserEvalTool,
])

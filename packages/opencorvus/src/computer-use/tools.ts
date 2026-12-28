import { Tool } from "@/tool/tool"
import {
  ComputerActParamsSchema,
  ComputerDiscoverParamsSchema,
  ComputerObserveParamsSchema,
  ComputerSessionParamsSchema,
} from "./protocol"
import { getComputerUseService } from "./service"

const ComputerSessionTool = Tool.define<typeof ComputerSessionParamsSchema, Record<string, unknown>>(
  "computer_session",
  {
    description:
      "Manage native host Computer Use sessions (`attach`, `status`, `escalate_desktop`, `destroy`, `health`). Use status without session_id to list this conversation's sessions (zero or one), or with session_id to inspect that exact session. Starts in non-intrusive window-first mode (`capture_scope: 'auto'`) with floating agent cursor. Explicit window capture scope pins a window-only session. Call `escalate_desktop` only after verifying window/UIA paths are insufficient.",
    parameters: ComputerSessionParamsSchema,
    previewDirection: "both",
    async execute(params, ctx) {
      return getComputerUseService().session(ctx.sessionID, params, await Tool.sessionOptions(ctx))
    },
  },
)

const ComputerDiscoverTool = Tool.define<typeof ComputerDiscoverParamsSchema, Record<string, unknown>>(
  "computer_discover",
  {
    description:
      "Read-only desktop inventory (`list_windows`, `list_apps`, `desktop_tree`). Filter by `pid` or `on_screen_only`. For `list_apps`, both filters apply together and on-screen requires a visible, non-minimized window owned by that process. `list_windows` returns window handles (exact decimal string `window_id`, `pid`, `app_name`, `title`, `bounds`, `z_index` (higher is in front, null if unknown), `window_kind`, and policy `blocked_reason`) without stealing focus.",
    parameters: ComputerDiscoverParamsSchema,
    previewDirection: "both",
    async execute(params, ctx) {
      return getComputerUseService().discover(ctx.sessionID, params, await Tool.sessionOptions(ctx))
    },
  },
)

export const ComputerObserveTool = Tool.define<typeof ComputerObserveParamsSchema, Record<string, unknown>>(
  "computer_observe",
  {
    description:
      "Window mode returns a lightweight accessibility tree/diff, control indices and tokens, and occlusion. Request include_screenshot: true for a single image (extra media cost). Zoom requires the current screenshot snapshot_id, pid, window_id and half-open region in presented image pixels. It issues a new snapshot_id with local pixel coordinates. Desktop mode captures the whole screen after explicit escalation.",
    parameters: ComputerObserveParamsSchema,
    previewDirection: "both",
    previewSamplePath: ["elements_sample"],
    async execute(params, ctx) {
      return getComputerUseService().observe(ctx.sessionID, params, await Tool.sessionOptions(ctx))
    },
  },
)

export const ComputerActTool = Tool.define<typeof ComputerActParamsSchema, Record<string, unknown>>(
  "computer_act",
  {
    description:
      "Execute ordered actions on one observation. Supply its snapshot_id. Use current element indices/tokens or pixel coordinates of that exact screenshot, including zoom. For type_text focus the control first. Try background delivery first; when an action returns COMPUTER_BACKGROUND_UNAVAILABLE, retry explicitly with delivery_mode: 'foreground' (including Windows modifier clicks and foreground keyboard actions). Desktop clicks and scroll require foreground delivery. Desktop clipboard, screen size and cursor position require desktop scope. Check completed_actions, failed_action and observe_error. For STALE_OBSERVATION inspect fresh state. Never replay uncertain input.",
    parameters: ComputerActParamsSchema,
    previewDirection: "both",
    previewSamplePath: ["observe", "elements_sample"],
    async execute(params, ctx) {
      return getComputerUseService().act(ctx.sessionID, params, await Tool.sessionOptions(ctx))
    },
  },
)

export const ComputerUseTools: readonly Tool.Info[] = Object.freeze([
  ComputerSessionTool,
  ComputerDiscoverTool,
  ComputerObserveTool,
  ComputerActTool,
])

import { Tool } from "@/tool/tool"
import {
  ComputerActParamsSchema,
  ComputerDiscoverParamsSchema,
  ComputerObserveParamsSchema,
  ComputerSessionParamsSchema,
} from "./protocol"
import { getComputerUseService } from "./service"

export const ComputerSessionTool = Tool.define<typeof ComputerSessionParamsSchema, Record<string, unknown>>(
  "computer_session",
  {
    description:
      "Manage native host Computer Use sessions (`attach`, `status`, `escalate_desktop`, `destroy`, `health`). Use status without session_id to list this conversation's sessions (zero or one), or with session_id to inspect that exact session. Starts in non-intrusive window-first mode (`capture_scope: 'auto'`) with floating agent cursor. Call `escalate_desktop` only after verifying window/UIA paths are insufficient.",
    parameters: ComputerSessionParamsSchema,
    previewDirection: "both",
    async execute(params, ctx) {
      return getComputerUseService().session(ctx.sessionID, params, await Tool.sessionOptions(ctx))
    },
  },
)

export const ComputerDiscoverTool = Tool.define<typeof ComputerDiscoverParamsSchema, Record<string, unknown>>(
  "computer_discover",
  {
    description:
      "Read-only desktop inventory (`list_windows`, `list_apps`, `desktop_tree`). Returns window handles (`window_id`, `pid`, `app_name`, `title`, `bounds`, `z_index` (higher is in front, null if unknown), `window_kind`, and policy `blocked_reason`) without stealing focus.",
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
      "Observe a target native window (`mode: 'window'`, returning UIA/AX accessibility tree + `element_token` handles + incremental diff + occlusion (`unknown` if overlap order is unavailable) + optional screenshot), native-res region crop (`mode: 'zoom'`), or full desktop (`mode: 'desktop'`, after explicit escalation).",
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
      "Execute an ordered batch of desktop actions (`click`, `double_click`, `right_click`, `set_value`, `type_text`, `press_key`, `hotkey`, `scroll`, `drag`, `bring_to_front`, `launch_app`, `close_app`). Prefer observed window controls and background delivery where supported. For set_value pass pid, the observed control and value directly. On STALE_OBSERVATION, observe again and check the new state before acting.",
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

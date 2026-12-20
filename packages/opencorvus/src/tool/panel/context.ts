import { Tool } from "../tool"
import { PanelUIRequestContext } from "./schemas"
import z from "zod"
import { PanelSurface, type PanelActor } from "@/panel/capability"
import { ControlPromptContext } from "@/control/prompt"

export function panelUIRequestContext(ctx: Tool.Context) {
  if (ctx.extra?.panelUIRequest === undefined) return undefined
  const request = PanelUIRequestContext.parse(ctx.extra.panelUIRequest)
  if (ctx.sessionID || ctx.messageID || ctx.callID) {
    throw new Error("Panel user-interface requests must not carry Session, message, or tool-call identity.")
  }
  return request
}

export function createPanelUIRequestToolContext(input: {
  surface: z.infer<typeof PanelSurface>
  requestID: string
}): Tool.Context {
  const request = PanelUIRequestContext.parse({
    protocol: "panel-ui-request",
    ...input,
  })
  return {
    sessionID: "",
    messageID: "",
    agent: "panel_ui",
    abort: new AbortController().signal,
    extra: { panelUIRequest: request },
    messages: [],
    executionSurface: Tool.executionSurface([], []),
    metadata() {},
  }
}

export function panelCancellationActor(actor: Exclude<PanelActor, "panel_ui">) {
  if (actor === "control_agent" || actor === "mission" || actor === "right_sidebar_conversation") return actor
  throw new Error(`panel.cancel_task is not permitted for actor ${actor}.`)
}

export function controlContext(ctx: Tool.Context): ControlPromptContext {
  return ControlPromptContext.parse(ctx.extra?.controlPromptContext)
}

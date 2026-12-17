import { Session } from ".."
import { HelperAgentRegistry } from "@/agent/helper-agent-registry"
import { sessionRuntimeFromNativeAgent } from "@/agent/session-agent-runtime"
import { Message } from "../message"
import { LLM } from "../llm"
import { resolveAgentModel } from "@/agent/model"
import { Log } from "../../util/log"
import { EffectiveConfig } from "@/config/effective"
import { collectLLMText } from "@/llm/activity"
import { boundTitleLine } from "@/title/derive"

const log = Log.create({ service: "session.prompt" })

export async function ensureTitle(input: { session: Session.Info; history: Message.WithParts[]; abort: AbortSignal }) {
  if (input.session.parentID) return
  if (!Session.isDefaultTitle(input.session.title)) return

  const first = input.history.find((m) => m.info.role === "user" && m.info.author === "user")
  if (first?.info.role !== "user") return
  const user = first.info

  // A standby loop can still hold the default title from its first turn.
  // Recheck before spending a request. The write also checks for edits during the stream.
  const current = await Session.getInProject({ sessionID: input.session.id, projectID: input.session.projectID })
  if (current.title !== input.session.title) return

  const config = await EffectiveConfig.effective({ sessionID: input.session.id })
  const agent = await HelperAgentRegistry.get("title", { config })
  const model = await resolveAgentModel("title", { sessionID: input.session.id })
  const messages = await Message.toModelMessages([first], model, { signal: input.abort })
  if (messages.length === 0) return
  const text = await collectLLMText({
    context: { sessionID: input.session.id, provider: model.providerID, model: model.id },
    external: input.abort,
    start: (run) =>
      LLM.stream({
        activity: { id: run.id, attempt: run.attempt },
        agentID: agent.name,
        agent: sessionRuntimeFromNativeAgent(agent),
        user,
        system: [],
        small: true,
        tools: {},
        model,
        abort: run.signal,
        sessionID: input.session.id,
        messages,
      }),
  }).catch((err) => log.error("failed to generate title", { error: err }))
  if (text) {
    const cleaned = text
      .replace(/<think>[\s\S]*?<\/think>\s*/g, "")
      .split("\n")
      .map((line) => line.trim())
      .find((line) => line.length > 0)
    if (!cleaned) return

    return Session.setTitle({ sessionID: input.session.id, title: boundTitleLine(cleaned), expectedTitle: input.session.title })
  }
}

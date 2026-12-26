import { type AgentSideConnection } from "@agentclientprotocol/sdk"
import { Log } from "../util/log"
import type { OpenCorvusClient, SessionMessageResponse } from "@opencorvus-ai/sdk"
import { type AssistantMessage } from "./agent-options"
import { ContextBudget } from "@/session/context-budget"
import { Config } from "@/config/config"
import { Provider } from "@/provider/provider"

export const log = Log.create({ service: "acp-agent" })

async function getContextLimit(
  sdk: OpenCorvusClient,
  sessionID: string,
  providerID: string,
  modelID: string,
  directory: string,
): Promise<number | null> {
  try {
    const [catalog, settings] = await Promise.all([
      sdk.config.providers({ directory }, { throwOnError: true }),
      sdk.session.config.get({ sessionID, directory }, { throwOnError: true }),
    ])
    const model = catalog.data.providers.find(p => p.id === providerID)?.models[modelID]
    if (!model) return null
    return ContextBudget.capacity({
      model: Provider.Model.parse(model),
      config: Config.Info.parse(settings.data.config),
    }).tokens
  } catch (error) {
    log.error("failed to resolve session context capacity", { error })
    return null
  }
}

export async function sendUsageUpdate(
  connection: Pick<AgentSideConnection, "sessionUpdate">,
  sdk: OpenCorvusClient,
  sessionID: string,
  directory: string,
  history?: readonly SessionMessageResponse[],
): Promise<void> {
  const messages =
    history ??
    (await sdk.session
      .messages({ sessionID, directory }, { throwOnError: true })
      .then((x) => x.data)
      .catch((error) => {
        log.error("failed to fetch messages for usage update", { error })
        return undefined
      }))

  if (!messages) return

  const assistantMessages = messages.filter(
    (m): m is { info: AssistantMessage; parts: SessionMessageResponse["parts"] } => m.info.role === "assistant",
  )

  // One assistant may span several requests. Only a settled step measures
  // occupancy, whereas cost is cumulative across the entire conversation.
  const lastAssistant = assistantMessages.findLast(m => m.parts.some(part => part.type === "step-finish"))
  const lastRequest = lastAssistant?.parts.findLast(part => part.type === "step-finish")
  if (!lastAssistant || !lastRequest) return
  const msg = lastAssistant.info
  const size = await getContextLimit(sdk, sessionID, msg.providerID, msg.modelID, directory)

  if (!size) {
    // Cannot calculate usage without known context size
    return
  }

  const used = ContextBudget.usageCount(lastRequest.tokens)
  const totalCost = assistantMessages.reduce((sum, m) => sum + m.info.cost, 0)

  await connection
    .sessionUpdate({
      sessionId: sessionID,
      update: {
        sessionUpdate: "usage_update",
        used,
        size,
        cost: { amount: totalCost, currency: "USD" },
      },
    })
    .catch((error) => {
      log.error("failed to send usage update", { error })
    })
}

import { type AgentSideConnection } from "@agentclientprotocol/sdk"
import { Log } from "../util/log"
import type { OpenCorvusClient, SessionMessageResponse } from "@opencorvus-ai/sdk"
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

  // Copied steps still occupy context. Only session-owned receipts contribute cost.
  const lastAssistant = messages.findLast(
    m => m.info.role === "assistant" && m.parts.some(part => part.type === "step-finish"),
  )
  if (lastAssistant?.info.role !== "assistant") return
  const lastRequest = lastAssistant.parts.findLast(part => part.type === "step-finish")
  if (!lastRequest) return
  const msg = lastAssistant.info
  const size = await getContextLimit(sdk, sessionID, msg.providerID, msg.modelID, directory)

  if (!size) {
    // Cannot calculate usage without known context size
    return
  }

  const used = ContextBudget.usageCount(lastRequest.tokens)
  let cost: { amount: number; currency: string } | undefined
  try {
    const { data } = await sdk.session.usage({ sessionID, directory }, { throwOnError: true })
    if (Number.isFinite(data.costUSD) && data.costUSD >= 0) cost = { amount: data.costUSD, currency: "USD" }
  } catch (error) {
    log.error("failed to fetch session cost for usage update", { error })
  }

  await connection
    .sessionUpdate({
      sessionId: sessionID,
      update: {
        sessionUpdate: "usage_update",
        used,
        size,
        ...(cost && { cost }),
      },
    })
    .catch((error) => {
      log.error("failed to send usage update", { error })
    })
}

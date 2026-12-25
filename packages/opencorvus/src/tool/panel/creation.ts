import { requirePanelInvocation } from "./identity"
import z from "zod"
import { buildPanelCreationFact } from "@/engine/panel-creation-fact"
import { Config } from "@/config/config"
import { resolveModelVariant } from "@/config/model-reference-validation"
import { EffectiveConfig } from "@/config/effective"
import { configuredDefaultModelRef } from "@/agent/model"
import { Session } from "@/session"
import { canonicalJSONValue } from "@/util/canonical-digest"
import { Provider } from "@/provider/provider"
import { NotFoundError } from "@/storage/db"
import { createRightSidebarConversationSession, rightSidebarConversationExperience } from "@/chat/session"

export function requireMissionTaskSemanticTitle(input: unknown): string {
  if (typeof input !== "string" || input.trim().length === 0) {
    throw new Error(
      'panel.create_task by actor "mission" requires create_task.title. ' +
        "Provide a short semantic title; the host formats the Mission prefix.",
    )
  }
  return input.trim().replace(/\s+/g, " ")
}

export function panelCreationMetadata(input: {
  operation: "wake_mission" | "wake_work"
  toolIdentity: Awaited<ReturnType<typeof requirePanelInvocation>>["toolIdentity"]
  params: unknown
  callerUserMessageID: string
}) {
  const { action, ...toolInput } = z.record(z.string(), z.unknown()).parse(input.params)
  if (action !== input.operation) {
    throw new Error(`panel.${input.operation} received a divergent umbrella action`)
  }
  return {
    panelCreation: buildPanelCreationFact({
      operation: input.operation,
      toolPartID: input.toolIdentity.toolPartID,
      toolCallID: input.toolIdentity.toolCallID,
      messageID: input.toolIdentity.messageID,
      callerUserMessageID: input.callerUserMessageID,
      params: toolInput,
    }),
  }
}

/** Forward the caller's model and only a compatible inherited selection from the same snapshot. */
export async function initialForwardedConversationOverlay(sessionID: string, requestedModel?: string) {
  const config = await EffectiveConfig.effective({ sessionID })
  const ref = requestedModel ? Provider.parseModel(requestedModel) : configuredDefaultModelRef(config)
  const model = `${ref.providerID}/${ref.modelID}`
  if (!config.variant) return { model }
  const target = await Provider.getModel(ref.providerID, ref.modelID, { config })
  const variant = resolveModelVariant(target, config.variant)
  return variant ? { model, variant } : { model }
}

export function assertPanelCreationMetadata(
  session: Session.Info,
  expected: ReturnType<typeof panelCreationMetadata>["panelCreation"],
): void {
  const actual = (session.metadata as { panelCreation?: unknown } | undefined)?.panelCreation
  if (
    canonicalJSONValue(actual, `Session ${session.id} panel creation`) !==
    canonicalJSONValue(expected, `Session ${session.id} expected panel creation`)
  ) {
    throw new Error(`Session ${session.id} is already bound to another persisted panel creation occurrence`)
  }
}

export function frozenPanelTargetModel(session: Session.Info) {
  const overlay = Config.parseStoredOverlay(session.metadata?.configOverlay)
  if (!overlay.model) {
    throw new Error(`Panel-created Session ${session.id} has no frozen model in its accepted config overlay`)
  }
  return { overlay, model: Provider.parseModel(overlay.model), modelID: overlay.model }
}

export async function ensurePanelWorkSession(input: {
  id: string
  title?: string
  configOverlay: Record<string, unknown>
  creationMetadata: ReturnType<typeof panelCreationMetadata>
}) {
  const existing = await Session.get(input.id).catch((error) => {
    if (NotFoundError.isInstance(error as Error)) return undefined
    throw error
  })
  if (existing) {
    if (rightSidebarConversationExperience(existing) !== "work") {
      throw new Error(`Panel Work identity ${input.id} is already owned by another Session kind`)
    }
    assertPanelCreationMetadata(existing, input.creationMetadata.panelCreation)
    return existing
  }
  try {
    return await createRightSidebarConversationSession("work", input)
  } catch (error) {
    const winner = await Session.get(input.id).catch(() => undefined)
    if (!winner) throw error
    assertPanelCreationMetadata(winner, input.creationMetadata.panelCreation)
    return winner
  }
}

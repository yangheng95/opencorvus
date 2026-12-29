import path from "node:path"
import { RequestError, type SessionConfigOption } from "@agentclientprotocol/sdk"
import { Identifier } from "../id/id"
import type { ACPSessionState } from "./types"
import { Provider } from "../provider/provider"
import { Instance } from "@/project/instance"
import { isWellFormedUnicode, LONE_SURROGATE_MESSAGE } from "@/util/unicode-schema"
import type { VisibleMessage } from "@opencorvus-ai/sdk"


type ModeOption = { id: string; name: string; description?: string }
export type AcpPrimarySurface = { availableModes: ModeOption[]; selectableModeIDs: string[]; defaultModeID: string }

export function selectableAcpModes(surface: AcpPrimarySurface, currentModeID: string): ModeOption[] {
  return surface.availableModes.filter((mode) => mode.id === currentModeID || surface.selectableModeIDs.includes(mode.id))
}
type ModelOption = {
  modelId: string
  name: string
  model: { providerID: string; modelID: string }
  variant?: string
}
export type AssistantMessage = Extract<VisibleMessage, { role: "assistant" }>

const DEFAULT_VARIANT_VALUE = "default"

export function resolveAcpPrimaryMode(input: {
  availableModes: readonly ModeOption[]
  currentModeID?: string
  defaultModeID: string
}): string {
  const selected = input.currentModeID ?? input.defaultModeID
  if (!input.availableModes.some((mode) => mode.id === selected)) {
    const source = input.currentModeID !== undefined ? "current" : "default"
    throw new Error(`ACP ${source} primary assistant ${JSON.stringify(selected)} is not available`)
  }
  return selected
}

export function resolvePersistedAcpPrimaryMode(
  input: AcpPrimarySurface & {
    messages: readonly { info: { id?: string; role: string; agent?: unknown } }[]
  },
): string {
  const lastUser = input.messages.findLast((message) => message.info.role === "user")?.info
  if (!lastUser) {
    return resolveAcpPrimaryMode({
      availableModes: input.availableModes,
      defaultModeID: input.defaultModeID,
    })
  }
  if (typeof lastUser.agent !== "string" || lastUser.agent.length === 0 || lastUser.agent.trim() !== lastUser.agent) {
    throw new Error(
      `ACP persisted user message ${JSON.stringify(lastUser.id ?? "<unknown>")} requires an exact primary assistant agent`,
    )
  }
  return resolveAcpPrimaryMode({
    availableModes: input.availableModes,
    currentModeID: lastUser.agent,
    defaultModeID: input.defaultModeID,
  })
}

export type AcpSessionListCursor = {
  updated: number
  sessionID: string
}

export function parseAcpAbsoluteCwd(cwd: string): string {
  if (typeof cwd !== "string") {
    throw RequestError.invalidParams({ field: "cwd", cwd }, "ACP working directory must be an absolute path")
  }
  if (!isWellFormedUnicode(cwd)) {
    throw RequestError.invalidParams({ field: "cwd" }, `ACP working directory: ${LONE_SURROGATE_MESSAGE}`)
  }
  const isWindowsDriveOrUnc = /^([A-Za-z]:[\\/]|\\\\[^\\/]+[\\/][^\\/]+)/.test(cwd)
  const valid =
    cwd.trim().length > 0 &&
    !cwd.includes("\0") &&
    path.isAbsolute(cwd) &&
    (process.platform !== "win32" || (isWindowsDriveOrUnc && !/[<>:"|?*\x00-\x1f]/.test(cwd.replace(/^[A-Za-z]:/, ""))))
  if (!valid) {
    throw RequestError.invalidParams({ field: "cwd", cwd }, "ACP working directory must be an absolute path")
  }
  return cwd
}

export function parseAcpSessionID(sessionId: string): string {
  const parsed = Identifier.schema("session").safeParse(sessionId)
  if (!parsed.success) {
    throw RequestError.invalidParams({ sessionId }, "Invalid canonical session identifier")
  }
  return parsed.data
}

function invalidAcpSessionListCursor(cursor: string): RequestError {
  return RequestError.invalidParams(
    { cursor },
    "ACP session list cursor must be the nextCursor token returned by listSessions",
  )
}

export function decodeAcpSessionListCursor(cursor: string): AcpSessionListCursor {
  let parsed: unknown
  try {
    parsed = JSON.parse(cursor)
  } catch {
    throw invalidAcpSessionListCursor(cursor)
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw invalidAcpSessionListCursor(cursor)
  }

  const record = parsed as Record<string, unknown>
  const updated = record.updated
  const sessionID = record.sessionID
  if (
    typeof updated !== "number" ||
    !Number.isSafeInteger(updated) || updated < 0 ||
    typeof sessionID !== "string" ||
    !Identifier.schema("session").safeParse(sessionID).success
  ) {
    throw invalidAcpSessionListCursor(cursor)
  }
  return { updated, sessionID }
}

/** State only holds explicit operator overrides. Resolve inherited choices at the point of use. */
export async function effectiveAcpSelection(state: Pick<ACPSessionState, "id" | "cwd" | "modeId" | "model" | "variant">) {
  const { configuredAgentVariant, resolveAgentModelRef } = await import("@/agent/model")
  const { EffectiveConfig } = await import("@/config/effective")
  return Instance.provide({
    directory: state.cwd,
    persistRegistration: false,
    fn: async () => {
      const layers = await EffectiveConfig.layers({ sessionID: state.id })
      const model = await resolveAgentModelRef(state.modeId, { layers, explicitModel: state.model })
      const variant =
        state.variant === undefined ? await configuredAgentVariant(state.modeId, layers) : (state.variant ?? undefined)
      return { model, variant }
    },
  })
}

function sortProvidersByName<T extends { name: string }>(providers: T[]): T[] {
  return [...providers].sort((a, b) => {
    const nameA = a.name.toLowerCase()
    const nameB = b.name.toLowerCase()
    if (nameA < nameB) return -1
    if (nameA > nameB) return 1
    return 0
  })
}

export function modelConfigOptions(currentModelId: string, availableModels: Map<string, ModelOption>): SessionConfigOption[] {
  return [
    {
      id: "model",
      name: "Model",
      category: "model",
      type: "select",
      currentValue: currentModelId,
      options: Array.from(availableModels.values(), (model) => ({ value: model.modelId, name: model.name })),
    },
  ]
}

export function modelVariants(options: Map<string, ModelOption>, model: ModelOption["model"]) {
  const variants: string[] = []
  for (const option of options.values()) {
    if (option.variant && option.model.providerID === model.providerID && option.model.modelID === model.modelID) {
      variants.push(option.variant)
    }
  }
  return variants
}

export function buildAvailableModels(providers: Array<{ id: string; name: string; models: Record<string, Pick<Provider.Model, "id" | "name" | "variants">> }>) {
  const options = new Map<string, ModelOption>()
  for (const provider of sortProvidersByName(providers)) {
    for (const model of Provider.sort(Object.values(provider.models))) {
      const base = {
        modelId: `${provider.id}/${model.id}`,
        name: `${provider.name}/${model.name}`,
        model: { providerID: provider.id, modelID: model.id },
      }
      options.set(base.modelId, base)
      for (const variant of Object.keys(model.variants ?? {})) {
        if (!variant || variant === DEFAULT_VARIANT_VALUE) continue
        const modelId = `${base.modelId}/${variant}`
        // Both names may contain slashes. An exact model wins, then the longest declared model prefix.
        const existing = options.get(modelId)
        if (existing && existing.model.modelID.length >= model.id.length) continue
        options.set(modelId, { modelId, name: `${base.name} (${variant})`, model: base.model, variant })
      }
    }
  }
  return options
}

export function buildVariantMeta(input: {
  model: { providerID: string; modelID: string }
  variant?: string
  availableVariants: string[]
}) {
  return {
    opencorvus: {
      modelId: `${input.model.providerID}/${input.model.modelID}`,
      variant: input.variant ?? null,
      availableVariants: input.availableVariants,
    },
  }
}

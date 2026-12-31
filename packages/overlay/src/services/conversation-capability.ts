import { invalidateReferenceCatalog } from "./reference-catalog-refresh"
import { appStore } from "../store/app"
import { apiJson, assertApiAuthorityCurrent, captureApiAuthority, isApiAuthorityCurrent } from "./api"
import type {
  ChatCapabilitySettings,
  ConversationCapabilityUpdate,
  WorkCapabilitySettings,
} from "@opencorvus-ai/sdk"

export type ConversationExperience = "chat" | "work"
export type ConversationCapabilityAssignment = ConversationCapabilityUpdate
export type ConversationCapabilitySettings = ChatCapabilitySettings | WorkCapabilitySettings
type SettingsByExperience = {
  chat: ChatCapabilitySettings
  work: WorkCapabilitySettings
}

function path(directory: string, experience: ConversationExperience) {
  const identity = directory.trim()
  if (!identity) throw new Error(`${experience} capability settings require a project directory`)
  return `${experience}/capability?${new URLSearchParams({ directory: identity }).toString()}`
}

export async function loadConversationCapability<Experience extends ConversationExperience>(
  directory: string,
  experience: Experience,
  authority = captureApiAuthority(),
  signal?: AbortSignal,
): Promise<SettingsByExperience[Experience]> {
  assertApiAuthorityCurrent(authority)
  if (!appStore.connected) throw new Error(`Cannot load ${experience} capabilities while disconnected`)
  return await apiJson<SettingsByExperience[Experience]>(path(directory, experience), { authority, signal })
}

export async function updateConversationCapability<Experience extends ConversationExperience>(
  directory: string,
  experience: Experience,
  assignment: ConversationCapabilityAssignment,
  authority = captureApiAuthority(),
): Promise<SettingsByExperience[Experience]> {
  assertApiAuthorityCurrent(authority)
  if (!appStore.connected) throw new Error(`Cannot update ${experience} capabilities while disconnected`)
  const response = await apiJson<SettingsByExperience[Experience]>(path(directory, experience), {
    authority,
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(assignment),
  })
  if (isApiAuthorityCurrent(authority)) invalidateReferenceCatalog()
  return response
}

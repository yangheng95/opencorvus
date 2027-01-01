import { resolveComposerIntentRoute, type ComposerIntent } from "@opencorvus-ai/transport-protocol"

export interface ComposerMissionDirectives {
  expertSquadIDs: readonly string[]
  missionSkillNames: readonly string[]
}

export function resolveComposerSubmitRoute(intent: ComposerIntent, directives: ComposerMissionDirectives) {
  const expertSquadIDs = [...new Set(directives.expertSquadIDs.map((id) => id.trim()).filter(Boolean))]
  const explicitMission = expertSquadIDs.length > 0 || directives.missionSkillNames.length > 0
  const route = resolveComposerIntentRoute(intent, explicitMission)
  if (route.kind === "conversation") return route
  return { ...route, explicitMission, expertSquadIDs: expertSquadIDs.length ? expertSquadIDs : undefined }
}

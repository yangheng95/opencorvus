import type { Config } from "@/config/config"
import { Provider } from "@/provider/provider"
import { SessionWake } from "@/session/wake"
import { missionOperatorWakeReason, openMissionExecutionWithWake } from "./execution-closure"
import { missionPendingPrompt, type MissionSession } from "./session"

export async function dispatchMissionDraft(
  session: MissionSession,
  requestID: string,
  model: string | undefined,
  validate: (patch: Config.Overlay) => Promise<void>,
  invalidPrompt: (error: Error) => never,
) {
  const { missionID } = session
  const configPatch = { prompt_profile: null, ...(model ? { model } : {}) }
  let prompt: string
  await openMissionExecutionWithWake({
    missionID,
    sessionID: session.id,
    source: "mission.dispatch",
    requestID,
    acceptedInput: async (persisted) => {
      const pending = persisted ?? missionPendingPrompt(session)
      if (!pending) throw invalidPrompt(new Error(`Mission ${missionID} has no pending operator prompt.`))
      if (!persisted) await validate(configPatch)
      prompt = pending.text
      return {
        text: prompt,
        model: model ?? null,
        attachments: [],
        configPatch,
        context: { surface: "mission.dispatch" },
      }
    },
    wake: async (admission) => {
      return SessionWake.wakeWithReceipt({
        sessionID: session.id,
        messageID: admission.messageID,
        textPartID: admission.textPartID,
        controlID: admission.controlID,
        prompt,
        author: "user",
        agent: "mission",
        model: model ? Provider.parseModel(model) : undefined,
        surface: "panel",
        userAuthored: true,
        reason: missionOperatorWakeReason(admission, missionID),
        commitBundle: admission.commitBundle,
        preflightBundle: admission.preflightBundle,
        ownerPreflight: admission.ownerPreflight,
        ownerLifecycle: admission.ownerLifecycle,
      })
    },
  })
}

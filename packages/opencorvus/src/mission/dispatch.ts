import type { Config } from "@/config/config"
import { Provider } from "@/provider/provider"
import { SessionWake } from "@/session/wake"
import { missionOperatorWakeReason, openMissionExecutionWithWake } from "./execution-closure"
import { MissionDispatchDraftConflictError, missionPendingPrompt, type MissionSession } from "./session"

export function missionWakePatch(model?: string, variant?: string | null): Config.Overlay {
  return { prompt_profile: null, ...(model ? { model } : {}), ...(variant !== undefined ? { variant } : {}) }
}

export async function dispatchMissionDraft(
  session: MissionSession,
  requestID: string,
  model: string | undefined,
  validate: (patch: Config.Overlay) => Promise<void>,
  invalidPrompt: (error: Error) => never,
  variant?: string | null,
  expectedRequest?: string,
) {
  const { missionID } = session
  const configPatch = missionWakePatch(model, variant)
  let prompt: string
  await openMissionExecutionWithWake({
    missionID,
    sessionID: session.id,
    source: "mission.dispatch",
    requestID,
    acceptedInput: async (persisted) => {
      const pending = persisted ?? missionPendingPrompt(session)
      if (!pending || (expectedRequest !== undefined && pending.text !== expectedRequest)) {
        throw new MissionDispatchDraftConflictError({
          message: pending
            ? `Mission ${missionID} prompt differs from the reviewed request.`
            : `Mission ${missionID} has no pending operator prompt.`,
          missionID,
          sessionID: session.id,
          requestID,
          reason: pending ? "changed" : "missing",
        })
      }
      if (!persisted) await validate(configPatch)
      prompt = pending.text
      return {
        text: prompt,
        model: model ?? null,
        ...(variant !== undefined ? { variant } : {}),
        attachments: [],
        configPatch,
        context: { surface: "mission.dispatch" },
      }
    },
    wake: async (admission, preparedSelection) => {
      return SessionWake.wakeWithReceipt({
        sessionID: session.id,
        messageID: admission.messageID,
        textPartID: admission.textPartID,
        controlID: admission.controlID,
        prompt,
        author: "user",
        agent: "mission",
        model: model ? Provider.parseModel(model) : undefined,
        variant: variant ?? undefined,
        preparedSelection,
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

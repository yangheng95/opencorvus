import type { Config } from "@/config/config"
import { materializeUserUploadParts } from "@/engine/user-upload-parts"
import { Provider } from "@/provider/provider"
import { SessionWake } from "@/session/wake"
import { missionOperatorAttachmentInputs, missionOperatorWakeReason, openMissionExecutionWithWake } from "./execution-closure"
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
  supplement?: { text: string; attachments?: Parameters<typeof materializeUserUploadParts>[0] },
) {
  const { missionID } = session
  if (supplement && expectedRequest === undefined) invalidPrompt(new Error("Missing reviewed Mission request"))
  const configPatch = missionWakePatch(model, variant)
  let prompt: string
  let parts: Awaited<ReturnType<typeof materializeUserUploadParts>>
  await openMissionExecutionWithWake({
    missionID,
    sessionID: session.id,
    source: "mission.dispatch",
    reviewedDraftText: expectedRequest,
    requestID,
    acceptedInput: async (persisted) => {
      const pending = persisted ?? missionPendingPrompt(session)
      // A replay has the entire accepted message. A fresh dispatch compares only the saved draft.
      const submitted = supplement?.text ? `${expectedRequest}\n\n${supplement.text}` : expectedRequest
      const reviewed = persisted ? submitted : expectedRequest
      if (!pending || (reviewed !== undefined && pending.text !== reviewed)) {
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
      prompt = submitted ?? pending.text
      parts = await materializeUserUploadParts(supplement?.attachments, "Mission dispatch attachment")
      return {
        text: prompt,
        model: model ?? null,
        ...(variant !== undefined ? { variant } : {}),
        attachments: missionOperatorAttachmentInputs(parts),
        configPatch,
        context: { surface: "mission.dispatch", ...(supplement && { draftLength: expectedRequest?.length }) },
      }
    },
    wake: async (admission, preparedSelection) => {
      return SessionWake.wakeWithReceipt({
        sessionID: session.id,
        messageID: admission.messageID,
        textPartID: admission.textPartID,
        controlID: admission.controlID,
        prompt,
        parts,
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

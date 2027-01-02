import { dispatchMissionDraft, missionWakePatch } from "@/mission/dispatch"
import { MissionExecutionOccurrenceConflictError } from "@/mission/execution-wake-admission"
import { hasAuthoredInput } from "@/control/message-schema"
import { MissionSessionAuthorityError } from "@/mission/public-session-authority"
import { type Context } from "hono"
import { HTTPException } from "hono/http-exception"
import { describeRoute, resolver } from "hono-openapi"
import { optionalJsonRequestBody, validateOptionalJsonRequestBody, validator } from "@/server/validator"
import z from "zod"
import { randomUUID } from "node:crypto"
import { Instance } from "@/project/instance"
import { Project } from "@/project/project"
import {
  ensureMissionSession,
  assertMissionExpertSquadSnapshot,
  MissionExpertSquadSnapshotMismatchError,
  findDeletedMissionSession,
  findExistingMissionSession,
  firstMissionWakeID,
  getMissionSessionByDirectory,
  missionVisibleExpertSquadIDs,
  missionProductPillar,
} from "@/mission/session"
import { MissionID, MissionPendingPrompt, MissionRequestedExpertSquadIDs, MissionVisibleExpertSquadIDs, ProductPillarSchema, nonBlankTrimmedString } from "@/mission/schema"
import { resolveMissionLaunchExpertSquadIDs } from "@/mission/expert-squad-authority"
import { MissionRecord, missionRecord } from "@/mission/projection"
import { Config } from "@/config/config"
import { MissingModelConfigError } from "@/config/model-resolution-error"
import { validateConfigModelReferences } from "@/config/model-reference-validation"
import { MissionVisibleExpertSquadCatalogError } from "@/expert-squad/prompt-profile-resolver/catalog"
import { Session } from "@/session"
import { SessionWake } from "@/session/wake"
import { isModelReference } from "@/provider/model-ref"
import { Provider } from "@/provider/provider"
import { resolveAgentModel } from "@/agent/model"
import { UserUploadList } from "@/engine/model"
import { materializeUserUploadParts } from "@/engine/user-upload-parts"
import { AuthReadUnavailableResponse, badRequestBody, badRequestOrNamedErrorResponse, errors, namedErrorResponse } from "../error"
import { requestID as resolveRequestID, resolveIdempotentRequestID } from "../error-handler"
import { PersistedProjectContext } from "@/server/persisted-project-context"
import { NotFoundError } from "@/storage/db"
import { assertArchiveTarget } from "@/session/archive-target"
import { ProjectConversationCreationUnavailableError } from "@/session/deletion-cleanup"
import { ArchiveDeleteQuery, ArchiveDeleteBody, HttpEmptyQuery } from "../query-schema"
import {
  TaskArchiveRequestBody,
  ExecutionStopRequestBody,
  type TaskCancellationRequestBody as TaskCancellationRequestBodyValue,
} from "@opencorvus-ai/transport-protocol"
import {
  closeMissionExecutionOperation,
  currentMissionExecutionClosure,
  MissionExecutionClosingError,
  missionOperatorAttachmentInputs,
  missionOperatorConfigPatch,
  missionOperatorWakeReason,
  openMissionExecutionWithWake,
} from "@/mission/execution-closure"
import {
  commitMissionArchiveRetention,
  findMissionDeleteRetention,
  renameMissionTitle,
  requestMissionDeleteRetention,
  requireCompletedMissionDeleteRetention,
  resumeMissionDeleteRetention,
} from "@/mission/retention"
import { missionDraftRoutes, MissionParam, type MissionSessionRecord, missionRouteSession, missionWakeBadRequest } from "./mission-drafts"

const MissionWakeInput = z
  .object({
    requestID: z.string().trim().min(1).max(200).optional(),
    missionID: MissionID.optional(),
    productPillar: ProductPillarSchema,
    text: z.string().max(32_000),
    attachments: UserUploadList.optional(),
    variant: z.string().trim().min(1).nullable().optional(),
    model: z
      .string()
      .refine(isModelReference, {
        message: 'Model must be in the format "provider/model".',
      })
      .optional(),
    expertSquadIDs: MissionRequestedExpertSquadIDs.optional(),
  })
  .strict()
  .refine(input => hasAuthoredInput(input.text, input.attachments), {
    path: ["text"],
    message: "Mission wake requires text or an attachment",
  })

const MissionWakeResult = z.object({
  missionID: MissionID,
  sessionID: z.string(),
  created: z.boolean(),
  productPillar: ProductPillarSchema,
})

const MissionDispatchInput = z
  .object({
    expectedRequest: MissionPendingPrompt.shape.text.optional(),
    supplement: z.object({
      text: z.string().trim().max(32_000),
      attachments: UserUploadList.optional(),
    }).strict().refine(value => hasAuthoredInput(value.text, value.attachments), {
      message: "A Mission draft supplement requires text or an attachment",
    }).optional(),
    requestID: z.string().trim().min(1).max(200).optional(),
    variant: z.string().trim().min(1).nullable().optional(),
    model: z
      .string()
      .refine(isModelReference, {
        message: 'Model must be in the format "provider/model".',
      })
      .optional(),
  })
  .strict()
  .refine(input => !input.supplement || input.expectedRequest !== undefined, {
    path: ["expectedRequest"],
    message: "Review the saved Mission request before adding a supplement",
  })

const MissionTitleInput = z
  .object({
    title: nonBlankTrimmedString(200, "Mission title must not be blank"),
  })
  .strict()

const MissionArchiveInput = TaskArchiveRequestBody

async function validateNewMissionWakeModel(c: Context, session: Session.Info | undefined, patch: Config.Overlay) {
  try {
    const stored = Config.parseStoredOverlay(session?.metadata?.configOverlay)
    const preview = Config.previewOverlayUpdate(await Config.get(), stored, missionOperatorConfigPatch(stored, patch))
    await validateConfigModelReferences(
      preview.effective,
      "mission.configOverlay",
      "project",
      Boolean(patch.variant || (patch.model && preview.effective.variant)),
    )
  } catch (error) {
    missionWakeBadRequest(c, error)
  }
  await resolveAgentModel("mission", {
    sessionID: session?.id,
    explicitModel: patch.model ? Provider.parseModel(patch.model) : undefined,
  })
}

async function closeMissionExecution(
  session: MissionSessionRecord,
  handle: "mission.abort" | "mission.delete" | "mission.archive",
  requestID: string,
  provenance: TaskCancellationRequestBodyValue & { expectedStopRevision?: string },
  signal?: AbortSignal,
  expectedArchivedAt?: number,
  idempotent?: boolean,
) {
  return closeMissionExecutionOperation({
    expectedArchivedAt,
    expectedStopRevision: provenance.expectedStopRevision,
    missionID: session.missionID,
    sessionID: session.id,
    source: handle,
    requestID,
    idempotent,
    provenance: { kind: "request", surface: provenance.surface, reason: provenance.reason },
    signal,
  })
}

export function MissionRoutes() {
  return missionDraftRoutes()
    .patch(
      "/:missionID/title",
      describeRoute({
        summary: "Rename a Mission",
        description: "Rename the Mission session title. The Mission record remains backed by the same mission session.",
        operationId: "mission.rename",
        responses: {
          200: {
            description: "Renamed Mission record",
            content: { "application/json": { schema: resolver(MissionRecord) } },
          },
          ...errors(400, 404),
          409: namedErrorResponse(
            "Archived or deleting Mission cannot be renamed",
            "ArchivedSessionMutationError",
            "MissionExecutionClosingError",
            "MissionDeleteRetentionRequestedError",
          ),
        },
      }),
      validator("param", MissionParam),
      validator("query", HttpEmptyQuery),
      validator("json", MissionTitleInput),
      async (c) => {
        const missionID = c.req.valid("param").missionID
        const session = await missionRouteSession(missionID)
        const updated = renameMissionTitle({
          missionID,
          sessionID: session.id,
          projectID: session.projectID,
          title: c.req.valid("json").title,
        })
        return c.json(missionRecord({ ...updated, missionID, productPillar: session.productPillar }))
      },
    )
    .patch(
      "/:missionID/archive",
      describeRoute({
        summary: "Archive or restore a Mission",
        description: "Stop and archive a Mission, or restore it without restarting execution.",
        operationId: "mission.setArchived",
        responses: {
          200: {
            description: "Mission archive state updated",
            content: { "application/json": { schema: resolver(MissionRecord) } },
          },
          ...errors(400, 404),
          409: namedErrorResponse(
            "Mission archive cancellation or closing conflict",
            "TaskCancellationIncompleteError",
            "MissionExecutionClosingError",
            "ArchiveTargetChangedError",
            "MissionDeleteRetentionRequestedError",
            "MissionSessionAuthorityError",
          ),
        },
      }),
      validator("param", MissionParam),
      validator("query", HttpEmptyQuery),
      validator("json", MissionArchiveInput),
      async (c) => {
        const missionID = c.req.valid("param").missionID
        const session = await missionRouteSession(missionID)
        const body = c.req.valid("json")
        const { archived } = body
        const explicitRequestID = resolveIdempotentRequestID(c)
        const requestID = explicitRequestID ?? resolveRequestID(c)
        let updated: Awaited<ReturnType<typeof Session.get>> | undefined
        while (!updated) {
          const closure = archived
            ? await closeMissionExecution(
                session,
                "mission.archive",
                requestID,
                body,
                c.req.raw.signal,
                undefined,
                Boolean(explicitRequestID),
              )
            : currentMissionExecutionClosure(session.id)
          if (archived && (!closure || closure.state !== "closed")) {
            throw new MissionSessionAuthorityError({
              message: `Mission ${missionID} must be closed before its archive projection can be updated.`,
              operation: "session.archive",
              canonicalOperation: "mission.setArchived",
              missionID,
              sessionID: session.id,
            })
          }
          // The exact initial archive request commits Session.time_archived in
          // the close terminal transaction. Its route is a reader of that
          // projection, while a later request over an already-closed Mission
          // enters the monotonic retention writer below.
          if (archived && closure?.source === "mission.archive" && closure.requestID === requestID) {
            const current = await Session.get(session.id)
            if (current.time.archived !== undefined) {
              updated = current
              continue
            }
          }
          const committed = await commitMissionArchiveRetention({
            missionID,
            sessionID: session.id,
            expectedClosureEventID: closure?.state === "closed" ? closure.eventID : undefined,
            archived,
            requestID: explicitRequestID,
          })
          if (committed.status === "committed") updated = committed.value
        }
        return c.json(missionRecord({ ...updated, missionID, productPillar: session.productPillar }))
      },
    )
    .post(
      "/:missionID/abort",
      describeRoute({
        summary: "Abort a Mission",
        description: "Abort the active Mission session loop for this Mission.",
        operationId: "mission.abort",
        responses: {
          200: {
            description: "Mission abort accepted",
            content: { "application/json": { schema: resolver(z.boolean()) } },
          },
          ...errors(400, 404),
          409: namedErrorResponse(
            "Mission abort cancellation or closing conflict",
            "TaskCancellationIncompleteError",
            "MissionExecutionClosingError",
          ),
        },
      }),
      validator("param", MissionParam),
      validator("query", HttpEmptyQuery),
      validator("json", ExecutionStopRequestBody),
      async (c) => {
        const session = await missionRouteSession(c.req.valid("param").missionID)
        const explicitRequestID = resolveIdempotentRequestID(c)
        await closeMissionExecution(
          session,
          "mission.abort",
          explicitRequestID ?? resolveRequestID(c),
          c.req.valid("json"),
          c.req.raw.signal,
          undefined,
          Boolean(explicitRequestID),
        )
        return c.json(true)
      },
    )
    .delete(
      "/:missionID",
      describeRoute({
        summary: "Delete a Mission",
        description:
          "Retire the Mission and hide it from current readers while retaining its immutable Task, Session, Message and lifecycle audit history.",
        operationId: "mission.delete",
        responses: {
          200: {
            description: "Mission deleted",
            content: { "application/json": { schema: resolver(z.boolean()) } },
          },
          ...errors(400, 404),
          409: namedErrorResponse(
            "Mission cancellation, closing, or archive conflict",
            "TaskCancellationIncompleteError",
            "MissionExecutionClosingError",
            "ArchiveTargetChangedError",
            "MissionDeleteRetentionOwnedError",
          ),
        },
      }),
      validator("param", MissionParam),
      validator("query", ArchiveDeleteQuery),
      validator("json", ArchiveDeleteBody),
      async (c) => {
        const missionID = c.req.valid("param").missionID
        const body = c.req.valid("json")
        const query = c.req.valid("query")
        if (
          query.expectedArchivedAt !== undefined &&
          body.expectedArchivedAt !== undefined &&
          query.expectedArchivedAt !== body.expectedArchivedAt
        ) {
          return c.json(badRequestBody("Conflicting archive timestamps"), 400)
        }
        const project = PersistedProjectContext.currentProject()
        const directory = PersistedProjectContext.currentDirectory()
        const existing = findMissionDeleteRetention({ missionID, projectID: project.id, directory })
        if (existing) {
          requireCompletedMissionDeleteRetention(
            await resumeMissionDeleteRetention({
              sessionID: existing.sessionID,
              projectID: project.id,
              signal: c.req.raw.signal,
            }),
          )
          return c.json(true)
        }
        const session = await getMissionSessionByDirectory({ projectID: project.id, missionID, directory })
        if (session.projectID !== project.id) throw new NotFoundError({ message: `Mission not found: ${missionID}` })
        const expectedArchivedAt = query.expectedArchivedAt ?? body.expectedArchivedAt
        assertArchiveTarget(expectedArchivedAt, session.time.archived)
        const explicitRequestID = resolveIdempotentRequestID(c)
        const requestID = explicitRequestID ?? resolveRequestID(c)
        while (true) {
          const closure = await closeMissionExecution(
            session,
            "mission.delete",
            requestID,
            body,
            c.req.raw.signal,
            expectedArchivedAt,
            Boolean(explicitRequestID),
          )
          if (closure.state !== "closed") throw new Error(`Mission ${missionID} delete close did not settle`)
          const requested = await requestMissionDeleteRetention({
            expectedArchivedAt,
            missionID,
            sessionID: session.id,
            expectedClosureEventID: closure.eventID,
            requestID,
            provenance: { kind: "request", surface: body.surface, reason: body.reason },
          })
          if (requested.status === "occurrence_changed") continue
          requireCompletedMissionDeleteRetention(
            await resumeMissionDeleteRetention({
              sessionID: session.id,
              projectID: session.projectID,
              signal: c.req.raw.signal,
            }),
          )
          return c.json(true)
        }
      },
    )
    .post(
      "/:missionID/dispatch",
      describeRoute({
        summary: "Dispatch a Mission draft",
        description:
          "Consume the Mission's pending operator prompt through the canonical visible user-message and streaming Mission wake path. " +
          "Supply expectedRequest to require the prompt you reviewed, including on replay. " +
          "A supplement sends additional user text and attachments together with that reviewed request. " +
          "Supply requestID to replay one exact accepted input even after the model catalog changes; " +
          "reusing it with changed model or prompt facts returns a conflict.",
        operationId: "mission.dispatch",
        requestBody: optionalJsonRequestBody(MissionDispatchInput),
        responses: {
          200: {
            description: "Mission dispatch accepted",
            content: { "application/json": { schema: resolver(MissionWakeResult) } },
          },
          400: badRequestOrNamedErrorResponse(
            "Mission dispatch request or model configuration rejected",
            MissingModelConfigError.Schema,
            Provider.ModelNotFoundError.Schema,
            "ConfigCandidateValidationError",
          ),
          ...errors(404),
          409: namedErrorResponse(
            "Mission execution is still completing its durable close operation",
            "MissionExecutionClosingError",
            "MissionExecutionWakeClosedError",
            "MissionExecutionWakeInputConflictError",
            "MissionDispatchDraftConflictError",
          ),
          503: AuthReadUnavailableResponse,
        },
      }),
      validator("param", MissionParam),
      validator("query", HttpEmptyQuery),
      async (c) => {
        const missionID = c.req.valid("param").missionID
        const input = await validateOptionalJsonRequestBody(c.req.raw, MissionDispatchInput)
        const session = await missionRouteSession(missionID)
        const requestID = resolveIdempotentRequestID(c, input.requestID) ?? resolveRequestID(c)
        await dispatchMissionDraft(
          session, requestID, input.model,
          patch => validateNewMissionWakeModel(c, session, patch), error => missionWakeBadRequest(c, error),
          input.variant, input.expectedRequest, input.supplement,
        )
        return c.json(
          MissionWakeResult.parse({
            missionID,
            sessionID: session.id,
            created: false,
            productPillar: session.productPillar,
          }),
        )
      },
    )
    .post(
      "/wake",
      describeRoute({
        summary: "Wake the Mission agent",
        description:
          "Start (or resume) a Mission agent session and inject a user prompt. " +
          "Omit `missionID` to start a new mission; supply it to resume an existing one. " +
          "On a first start, reuse requestID to join the same Mission in the same Project and directory. " +
          "Supply requestID to join one exact accepted prompt, model, attachment and config input even after the model catalog changes; " +
          "reusing it with drift returns a conflict.",
        operationId: "mission.wake",
        responses: {
          200: {
            description: "Mission wake accepted",
            content: { "application/json": { schema: resolver(MissionWakeResult) } },
          },
          400: badRequestOrNamedErrorResponse(
            "Mission wake request, model configuration, or immutable Expert Squad snapshot rejected",
            MissingModelConfigError.Schema,
            Provider.ModelNotFoundError.Schema,
            "ConfigCandidateValidationError",
            "MissionExpertSquadSnapshotMismatchError",
            MissionVisibleExpertSquadCatalogError.Schema,
          ),
          ...errors(404),
          409: namedErrorResponse(
            "Mission wake conflicts with the current execution occurrence or an accepted input",
            "MissionExecutionClosingError",
            "MissionExecutionWakeClosedError",
            "MissionExecutionWakeInputConflictError",
            MissionExecutionOccurrenceConflictError.Schema,
            "AttachmentMediaTypeConflictError",
          ),
          410: {
            description: "The Mission created for this first-launch request ID was deleted",
            content: { "application/json": { schema: resolver(ProjectConversationCreationUnavailableError.Schema) } },
          },
          503: AuthReadUnavailableResponse,
        },
      }),
      validator("query", HttpEmptyQuery),
      validator("json", MissionWakeInput),
      async (c) => {
        const input = c.req.valid("json")
        const requestID = resolveIdempotentRequestID(c, input.requestID) ?? randomUUID()
        const firstLaunch = input.missionID === undefined
        const configPatch = missionWakePatch(input.model, input.variant)
        const resolveLaunchSquads = async () => {
          try {
            return await resolveMissionLaunchExpertSquadIDs({
              projectDirectory: Instance.project.worktree,
              productPillar: input.productPillar,
              requestedExpertSquadIDs: input.expertSquadIDs,
            })
          } catch (error) {
            missionWakeBadRequest(c, error)
          }
        }
        let preValidatedFirstLaunchSquads: MissionVisibleExpertSquadIDs | undefined
        if (firstLaunch && !Project.get(Instance.project.id)) {
          preValidatedFirstLaunchSquads = await resolveLaunchSquads()
          await validateNewMissionWakeModel(c, undefined, configPatch)
          await Instance.ensureRegistered()
        }
        const missionID = input.missionID ?? firstMissionWakeID(requestID)
        const existingSessionID = findExistingMissionSession({ missionID, directory: Instance.directory })
        const existingSession = existingSessionID ? await Session.get(existingSessionID) : undefined
        if (!firstLaunch && !existingSession) {
          throw new NotFoundError({ message: `Mission not found: ${missionID}` })
        }
        if (firstLaunch && !existingSession) {
          const deletedSessionID = findDeletedMissionSession({ missionID, directory: Instance.directory })
          if (deletedSessionID) {
            throw new ProjectConversationCreationUnavailableError({
              message: `Mission ${missionID} was deleted.`,
              sessionID: deletedSessionID,
            })
          }
        }
        let session = existingSession
        let initialSquads: MissionVisibleExpertSquadIDs | undefined
        if (!session) {
          if (preValidatedFirstLaunchSquads) {
            initialSquads = preValidatedFirstLaunchSquads
          } else {
            initialSquads = await resolveLaunchSquads()
            await validateNewMissionWakeModel(c, undefined, configPatch)
          }
          try {
            session = await ensureMissionSession({
              missionID,
              defaultCwd: Instance.directory,
              productPillar: input.productPillar,
              heldExpertSquadIDs: initialSquads,
            })
          } catch (error) {
            if (error instanceof MissionExpertSquadSnapshotMismatchError) missionWakeBadRequest(c, error)
            throw error
          }
        }
        const missionSession = session
        let attachmentParts: Awaited<ReturnType<typeof materializeUserUploadParts>>
        await openMissionExecutionWithWake({
          missionID,
          sessionID: missionSession.id,
          source: "mission.wake",
          requestID,
          acceptedInput: async (persisted) => {
            let launchSquads = initialSquads
            if (existingSession) {
              try {
                if (missionProductPillar(existingSession) !== input.productPillar) {
                  throw new Error(`Mission ${missionID} already holds a different immutable product pillar.`)
                }
                const held = missionVisibleExpertSquadIDs(existingSession)
                launchSquads = input.expertSquadIDs === undefined
                  ? held
                  : persisted
                    ? MissionVisibleExpertSquadIDs.parse(input.expertSquadIDs)
                    : await resolveLaunchSquads()
                assertMissionExpertSquadSnapshot(missionID, held, launchSquads)
              } catch (error) {
                if (error instanceof HTTPException) throw error
                missionWakeBadRequest(c, error)
              }
              if (!persisted) await validateNewMissionWakeModel(c, existingSession, configPatch)
            }
            attachmentParts = await materializeUserUploadParts(input.attachments, "mission wake attachment")
            return {
              text: input.text,
              model: input.model ?? null,
              ...(input.variant !== undefined ? { variant: input.variant } : {}),
              attachments: missionOperatorAttachmentInputs(attachmentParts),
              configPatch,
              context: {
                surface: "mission.wake",
                productPillar: input.productPillar,
                heldExpertSquadIDs: launchSquads,
              },
            }
          },
          wake: async (admission, preparedSelection) => {
            return SessionWake.wakeWithReceipt({
              sessionID: missionSession.id,
              messageID: admission.messageID,
              textPartID: admission.textPartID,
              controlID: admission.controlID,
              prompt: input.text,
              author: "user",
              agent: "mission",
              model: input.model ? Provider.parseModel(input.model) : undefined,
              variant: input.variant ?? undefined,
              preparedSelection,
              surface: "panel",
              userAuthored: true,
              parts: attachmentParts,
              reason: missionOperatorWakeReason(admission, missionID),
              commitBundle: admission.commitBundle,
              preflightBundle: admission.preflightBundle,
              ownerPreflight: admission.ownerPreflight,
              ownerLifecycle: admission.ownerLifecycle,
            })
          },
        })
        return c.json(
          MissionWakeResult.parse({
            missionID,
            sessionID: missionSession.id,
            created: firstLaunch || !existingSessionID,
            productPillar: input.productPillar,
          }),
        )
      },
    )
}

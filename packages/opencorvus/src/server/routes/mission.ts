import { dispatchMissionDraft, missionWakePatch } from "@/mission/dispatch"
import { hasAuthoredInput } from "@/control/message-schema"
import { MissionSessionAuthorityError } from "@/mission/public-session-authority"
import { Hono, type Context } from "hono"
import { HTTPException } from "hono/http-exception"
import { describeRoute, resolver } from "hono-openapi"
import { validator } from "@/server/validator"
import z from "zod"
import { randomUUID } from "node:crypto"
import { conversationMessageHasDisplay } from "@/conversation/view"
import { Instance } from "@/project/instance"
import {
  ensureMissionSession,
  createMissionDraft,
  assertMissionExpertSquadSnapshot,
  MissionExpertSquadSnapshotMismatchError,
  findExistingMissionSession,
  firstMissionWakeID,
  getMissionSessionByDirectory,
  listGlobalMissionSessions,
  missionVisibleExpertSquadIDs,
  missionProductPillar,
  editMissionPendingPrompt,
} from "@/mission/session"
import {
  MissionID,
  MissionPendingPrompt,
  MissionRequestedExpertSquadIDs,
  MissionVisibleExpertSquadIDs,
  ProductPillarSchema,
} from "@/mission/schema"
import { resolveMissionLaunchExpertSquadIDs } from "@/mission/expert-squad-authority"
import { MissionRecord, missionRecord, missionStatusRecord } from "@/mission/projection"
import { Config } from "@/config/config"
import { MissingModelConfigError } from "@/config/model-resolution-error"
import { Auth } from "@/auth"
import { validateConfigModelReferences } from "@/config/model-reference-validation"
import { MissionVisibleExpertSquadCatalogError } from "@/expert-squad/prompt-profile-resolver/catalog"
import { NamedError } from "@opencorvus-ai/util/error"
import { MissionStatusSnapshot } from "@/status/task-status-snapshot"
import { Session } from "@/session"
import { SessionWake } from "@/session/wake"
import { enrichStandaloneSessionTranscript } from "@/protocol/session-mirror"
import { isModelReference } from "@/provider/model-ref"
import { Provider } from "@/provider/provider"
import { resolveAgentModel } from "@/agent/model"
import { buildMissionProjectArchive, ProjectArchiveUnsupportedProjectError } from "@/engine/task-project-archive"
import { UserUploadList } from "@/engine/model"
import { materializeUserUploadParts } from "@/engine/user-upload-parts"
import {
  AuthReadUnavailableResponse,
  badRequestBody,
  badRequestOrNamedErrorResponse,
  errors,
  namedErrorResponse,
} from "../error"
import { requestID as resolveRequestID } from "../error-handler"
import { PersistedProjectContext } from "@/server/persisted-project-context"
import { NotFoundError } from "@/storage/db"
import { MissionDurableActivityCursorSchema, readMissionDurableActivity } from "@/engine/durable-activity"
import { assertArchiveTarget } from "@/session/archive-target"
import { ArchiveDeleteQuery, ArchiveDeleteBody, HttpSessionListQuery } from "../query-schema"
import {
  TaskArchiveRequestBody,
  TaskCancellationRequestBody,
  type TaskCancellationRequestBody as TaskCancellationRequestBodyValue,
} from "@opencorvus-ai/transport-protocol"
import {
  closeMissionExecutionOperation,
  currentMissionExecutionClosure,
  missionOperatorAttachmentInputs,
  missionOperatorConfigPatch,
  missionOperatorWakeReason,
  openMissionExecutionWithWake,
} from "@/mission/execution-closure"
import {
  commitMissionArchiveRetention,
  findMissionDeleteRetention,
  requestMissionDeleteRetention,
  requireCompletedMissionDeleteRetention,
  resumeMissionDeleteRetention,
} from "@/mission/retention"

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

const MissionDraftInput = z
  .object({
    requestID: z.string().trim().min(1).max(200).optional(),
    title: z.string().trim().min(1).max(200),
    request: MissionPendingPrompt.shape.text,
    productPillar: ProductPillarSchema,
    expertSquadIDs: MissionRequestedExpertSquadIDs.optional(),
  })
  .strict()

const MissionDispatchInput = z
  .object({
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

const MissionDraftEditInput = z
  .object({ request: MissionPendingPrompt.shape.text, expectedRequest: MissionPendingPrompt.shape.text })
  .strict()

const MissionParam = z.object({
  missionID: MissionID,
})

const MissionTitleInput = z
  .object({
    title: z.string().trim().min(1).max(200),
  })
  .strict()

const MissionArchiveInput = TaskArchiveRequestBody

const ProjectArchiveUnsupportedProjectResponse = z.object({
  message: z.string(),
})

type MissionSessionRecord = Awaited<ReturnType<typeof getMissionSessionByDirectory>>

function missionRouteSession(missionID: string): Promise<MissionSessionRecord> {
  return getMissionSessionByDirectory({ projectID: Instance.project.id, missionID, directory: Instance.directory })
}

function missionWakeBadRequest(c: Context, error: unknown): never {
  if (Auth.findReadError(error)) throw error
  const body =
    error instanceof MissionExpertSquadSnapshotMismatchError ||
    error instanceof MissionVisibleExpertSquadCatalogError ||
    Provider.ModelNotFoundError.isInstance(error) ||
    MissingModelConfigError.isInstance(error) ||
    (error instanceof NamedError && error.name === "ConfigCandidateValidationError")
      ? error.toObject()
      : badRequestBody(error instanceof Error ? error.message : String(error))
  throw new HTTPException(400, { res: c.json(body, 400), cause: error })
}

async function validateNewMissionWakeModel(c: Context, session: Session.Info | undefined, patch: Config.Overlay) {
  try {
    const stored = Config.parseStoredOverlay(session?.metadata?.configOverlay)
    const preview = Config.previewOverlayUpdate(await Config.get(), stored, missionOperatorConfigPatch(stored, patch))
    await validateConfigModelReferences(preview.effective, "mission.configOverlay", "project", !!patch.variant)
  } catch (error) {
    missionWakeBadRequest(c, error)
  }
  await resolveAgentModel("mission", {
    sessionID: session?.id,
    explicitModel: patch.model ? Provider.parseModel(patch.model) : undefined,
  })
}

async function missionTranscript(sessionID: string) {
  return enrichStandaloneSessionTranscript(await Session.messages({ sessionID })).filter(conversationMessageHasDisplay)
}

async function closeMissionExecution(
  session: MissionSessionRecord,
  handle: "mission.abort" | "mission.delete" | "mission.archive",
  requestID: string,
  provenance: TaskCancellationRequestBodyValue,
  signal?: AbortSignal,
  expectedArchivedAt?: number,
) {
  return closeMissionExecutionOperation({
    expectedArchivedAt,
    missionID: session.missionID,
    sessionID: session.id,
    source: handle,
    requestID,
    provenance: { kind: "request", surface: provenance.surface, reason: provenance.reason },
    signal,
  })
}

export function MissionRoutes() {
  return new Hono()
    .post(
      "/draft",
      describeRoute({
        summary: "Create a Mission draft",
        description:
          "Create a backlog Mission with an immutable Expert Squad snapshot and one pending operator prompt. " +
          "Reuse requestID to recover the same Mission after a lost response; different input conflicts. " +
          "No model is invoked until the operator dispatches the Mission.",
        operationId: "mission.createDraft",
        responses: {
          200: {
            description: "Mission draft created",
            content: { "application/json": { schema: resolver(MissionRecord) } },
          },
          400: badRequestOrNamedErrorResponse(
            "Mission draft request or Expert Squad selection rejected",
            MissionVisibleExpertSquadCatalogError.Schema,
          ),
          409: namedErrorResponse("The draft request is already bound or its Mission is being deleted", "MissionDraftCreationConflictError"),
          410: namedErrorResponse("The accepted Mission has been deleted", "MissionDraftCreationUnavailableError"),
        },
      }),
      validator("json", MissionDraftInput),
      async (c) => {
        const input = c.req.valid("json")
        const created = await createMissionDraft({
          ...input,
          resolveExpertSquadIDs: async () => {
            try {
              return await resolveMissionLaunchExpertSquadIDs({
                projectDirectory: Instance.project.worktree,
                productPillar: input.productPillar,
                requestedExpertSquadIDs: input.expertSquadIDs,
              })
            } catch (error) {
              missionWakeBadRequest(c, error)
            }
          },
        })
        return c.json(missionRecord(created))
      },
    )
    .get(
      "/",
      describeRoute({
        summary: "List Missions",
        description:
          "List Mission records across project directories. Each record is backed by " +
          'exactly one kind="mission" session and can be opened through the session ' +
          "conversation/event routes. Board lanes are exclusive read-time projections from Mission completion, " +
          "pending interaction, Task lifecycle, and Mission execution facts.",
        operationId: "mission.list",
        responses: {
          200: {
            description: "Mission records",
            content: { "application/json": { schema: resolver(MissionRecord.array()) } },
          },
          ...errors(400),
        },
      }),
      validator("query", HttpSessionListQuery),
      async (c) => {
        const query = c.req.valid("query")
        const records: z.infer<typeof MissionRecord>[] = []
        for await (const session of listGlobalMissionSessions(query)) {
          records.push(missionRecord(session))
        }
        return c.json(records)
      },
    )
    .get(
      "/:missionID/status",
      describeRoute({
        summary: "Get Mission status",
        description:
          "Collect current Mission and Task activity with each Task's diagnostic lifecycle, Requirement acceptance, and per-Slice fact facets. " +
          'Mission and Task `status` fields are normalized to "running" or "inactive"; each Goal detail independently exposes exact activity and review associations.',
        operationId: "mission.status",
        responses: {
          200: {
            description: "Mission status snapshot",
            content: { "application/json": { schema: resolver(MissionStatusSnapshot) } },
          },
          ...errors(404),
        },
      }),
      validator("param", MissionParam),
      async (c) => {
        const session = await missionRouteSession(c.req.valid("param").missionID)
        return c.json(missionStatusRecord(session))
      },
    )
    .get(
      "/:missionID/activity-cursor",
      describeRoute({
        summary: "Get Mission durable activity cursor",
        description:
          "Return the canonical latest durable activity occurrence across the Mission Session tree and all child Task execution trees.",
        operationId: "mission.activityCursor",
        responses: {
          200: {
            description: "Mission durable activity cursor",
            content: { "application/json": { schema: resolver(MissionDurableActivityCursorSchema) } },
          },
          ...errors(404),
        },
      }),
      validator("param", MissionParam),
      async (c) => {
        const session = await missionRouteSession(c.req.valid("param").missionID)
        return c.json(
          readMissionDurableActivity({
            projectID: session.projectID,
            missionID: session.missionID,
            sessionID: session.id,
          }),
        )
      },
    )
    .get(
      "/:missionID/project-archive",
      describeRoute({
        summary: "Download Mission project archive",
        description:
          "Return a ZIP containing the Mission project's Git-included files plus Mission execution evidence exported from Mission projections.",
        operationId: "mission.projectArchive",
        responses: {
          200: {
            description: "ZIP archive",
            content: {
              "application/zip": {
                schema: resolver(z.string()),
              },
            },
          },
          422: {
            description: "Mission project is not a Git worktree",
            content: {
              "application/json": {
                schema: resolver(ProjectArchiveUnsupportedProjectResponse),
              },
            },
          },
          ...errors(404),
        },
      }),
      validator("param", MissionParam),
      async (c) => {
        const session = await missionRouteSession(c.req.valid("param").missionID)
        const record = missionRecord(session)
        const archiveStatus = missionStatusRecord(session)
        try {
          const archive = await buildMissionProjectArchive({
            missionID: session.missionID,
            sessionID: session.id,
            projectID: session.projectID,
            title: session.title,
            directory: session.directory,
            record,
            status: archiveStatus,
            tasks: record.tasks,
            transcript: await missionTranscript(session.id),
          })
          return new Response(archive.bytes, {
            status: 200,
            headers: {
              "content-type": "application/zip",
              "content-disposition": `attachment; filename="${archive.filename}"`,
              "content-length": String(archive.bytes.byteLength),
              "x-opencorvus-archive-file-count": String(archive.fileCount),
            },
          })
        } catch (error) {
          if (error instanceof ProjectArchiveUnsupportedProjectError) {
            return c.json({ message: error.message }, 422)
          }
          throw error
        }
      },
    )
    .patch(
      "/:missionID/draft",
      describeRoute({
        summary: "Edit a Mission draft",
        description:
          "Save an existing unarchived Mission draft using its expected current text. " +
          "An already-saved target text returns the current record without another write. " +
          "Saving does not start execution or change accepted Messages.",
        operationId: "mission.editDraft",
        responses: {
          200: {
            description: "Saved Mission draft",
            content: { "application/json": { schema: resolver(MissionRecord) } },
          },
          ...errors(400, 404),
          409: namedErrorResponse(
            "Mission draft changed, was consumed, or is archived",
            "MissionDraftEditConflictError",
          ),
        },
      }),
      validator("param", MissionParam),
      validator("json", MissionDraftEditInput),
      async (c) => {
        const session = await missionRouteSession(c.req.valid("param").missionID)
        const updated = await editMissionPendingPrompt({
          sessionID: session.id,
          missionID: session.missionID,
          ...c.req.valid("json"),
        })
        return c.json(missionRecord({ ...updated, missionID: session.missionID, productPillar: session.productPillar }))
      },
    )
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
        },
      }),
      validator("param", MissionParam),
      validator("json", MissionTitleInput),
      async (c) => {
        const missionID = c.req.valid("param").missionID
        const session = await missionRouteSession(missionID)
        const updated = await Session.setTitle({ sessionID: session.id, title: c.req.valid("json").title })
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
      validator("json", MissionArchiveInput),
      async (c) => {
        const missionID = c.req.valid("param").missionID
        const session = await missionRouteSession(missionID)
        const body = c.req.valid("json")
        const { archived } = body
        const requestID = resolveRequestID(c)
        let updated: Awaited<ReturnType<typeof Session.get>> | undefined
        while (!updated) {
          const closure = archived
            ? await closeMissionExecution(session, "mission.archive", requestID, body, c.req.raw.signal)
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
            updated = await Session.get(session.id)
            continue
          }
          const committed = await commitMissionArchiveRetention({
            missionID,
            sessionID: session.id,
            expectedClosureEventID: closure?.state === "closed" ? closure.eventID : undefined,
            archived,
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
      validator("json", TaskCancellationRequestBody),
      async (c) => {
        const session = await missionRouteSession(c.req.valid("param").missionID)
        await closeMissionExecution(
          session,
          "mission.abort",
          resolveRequestID(c),
          c.req.valid("json"),
          c.req.raw.signal,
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
        const requestID = resolveRequestID(c)
        while (true) {
          const closure = await closeMissionExecution(session, "mission.delete", requestID, body, c.req.raw.signal, expectedArchivedAt)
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
          "Supply requestID to replay one exact accepted input even after the model catalog changes; " +
          "reusing it with changed model or prompt facts returns a conflict.",
        operationId: "mission.dispatch",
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
      validator("json", MissionDispatchInput),
      async (c) => {
        const missionID = c.req.valid("param").missionID
        const input = c.req.valid("json")
        const session = await missionRouteSession(missionID)
        const requestID = input.requestID ?? resolveRequestID(c)
        await dispatchMissionDraft(
          session, requestID, input.model,
          patch => validateNewMissionWakeModel(c, session, patch), error => missionWakeBadRequest(c, error), input.variant,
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
            "Mission execution is still completing its durable close operation",
            "MissionExecutionClosingError",
            "MissionExecutionWakeClosedError",
            "MissionExecutionWakeInputConflictError",
            "AttachmentMediaTypeConflictError",
          ),
          503: AuthReadUnavailableResponse,
        },
      }),
      validator("json", MissionWakeInput),
      async (c) => {
        const input = c.req.valid("json")
        const requestID = input.requestID ?? randomUUID()
        const firstLaunch = input.missionID === undefined
        const missionID = input.missionID ?? firstMissionWakeID(requestID)
        const existingSessionID = findExistingMissionSession({ missionID, directory: Instance.directory })
        const existingSession = existingSessionID ? await Session.get(existingSessionID) : undefined
        if (!firstLaunch && !existingSession) {
          throw new NotFoundError({ message: `Mission not found: ${missionID}` })
        }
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
        let session = existingSession
        let initialSquads: MissionVisibleExpertSquadIDs | undefined
        if (!session) {
          initialSquads = await resolveLaunchSquads()
          await validateNewMissionWakeModel(c, undefined, configPatch)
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

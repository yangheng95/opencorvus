import { Hono, type Context } from "hono"
import { HTTPException } from "hono/http-exception"
import { describeRoute, resolver } from "hono-openapi"
import { validator } from "@/server/validator"
import z from "zod"
import { conversationMessageHasDisplay } from "@/conversation/view"
import { Instance } from "@/project/instance"
import { Project } from "@/project/project"
import { PersistedProjectContext } from "@/server/persisted-project-context"
import {
  createMissionDraft,
  MissionExpertSquadSnapshotMismatchError,
  getMissionSessionByDirectory,
  listGlobalMissionSessions,
  editMissionPendingPrompt,
} from "@/mission/session"
import {
  MissionID,
  MissionPendingPrompt,
  MissionRequestedExpertSquadIDs,
  nonBlankTrimmedString,
  ProductPillarSchema,
} from "@/mission/schema"
import { resolveMissionLaunchExpertSquadIDs } from "@/mission/expert-squad-authority"
import { MissionRecord, missionRecord, missionStatusRecord } from "@/mission/projection"
import { MissingModelConfigError } from "@/config/model-resolution-error"
import { Auth } from "@/auth"
import { MissionVisibleExpertSquadCatalogError } from "@/expert-squad/prompt-profile-resolver/catalog"
import { NamedError } from "@opencorvus-ai/util/error"
import { MissionStatusSnapshot } from "@/status/task-status-snapshot"
import { Session } from "@/session"
import { enrichStandaloneSessionTranscript } from "@/protocol/session-mirror"
import { Provider } from "@/provider/provider"
import { buildMissionProjectArchive, ProjectArchiveUnsupportedProjectError } from "@/engine/task-project-archive"
import { badRequestBody, badRequestOrNamedErrorResponse, errors, namedErrorResponse } from "../error"
import { resolveIdempotentRequestID } from "../error-handler"
import { MissionDurableActivityCursorSchema, readMissionDurableActivity } from "@/engine/durable-activity"
import { HttpEmptyQuery, HttpSessionListQuery } from "../query-schema"

const ProjectArchiveUnsupportedProjectResponse = z.object({
  message: z.string(),
})

const MissionDraftInput = z
  .object({
    requestID: nonBlankTrimmedString(200, "Mission draft requestID requires text").optional(),
    title: nonBlankTrimmedString(200, "Mission draft title requires text"),
    request: MissionPendingPrompt.shape.text,
    productPillar: ProductPillarSchema,
    expertSquadIDs: MissionRequestedExpertSquadIDs.optional(),
  })
  .strict()

const MissionDraftEditInput = z
  .object({ request: MissionPendingPrompt.shape.text, expectedRequest: MissionPendingPrompt.shape.text })
  .strict()

export const MissionParam = z.object({
  missionID: MissionID,
})

export type MissionSessionRecord = Awaited<ReturnType<typeof getMissionSessionByDirectory>>

export function missionRouteSession(missionID: string): Promise<MissionSessionRecord> {
  return getMissionSessionByDirectory({ projectID: Instance.project.id, missionID, directory: Instance.directory })
}

function persistedMissionRouteSession(missionID: string): Promise<MissionSessionRecord> {
  return getMissionSessionByDirectory({
    projectID: PersistedProjectContext.currentProject().id,
    missionID,
    directory: PersistedProjectContext.currentDirectory(),
  })
}

export function missionWakeBadRequest(c: Context, error: unknown): never {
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

async function missionTranscript(sessionID: string) {
  return enrichStandaloneSessionTranscript(await Session.messages({ sessionID })).filter(conversationMessageHasDisplay)
}

export function missionDraftRoutes() {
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
      validator("query", HttpEmptyQuery),
      validator("json", MissionDraftInput),
      async (c) => {
        const input = c.req.valid("json")
        const requestID = resolveIdempotentRequestID(c, input.requestID)
        const resolveSquads = async () => {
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
        const preResolvedSquads = Project.get(Instance.project.id) ? undefined : await resolveSquads()
        await Instance.ensureRegistered()
        const created = await createMissionDraft({
          ...input,
          ...(requestID !== undefined ? { requestID } : {}),
          resolveExpertSquadIDs: preResolvedSquads ? async () => preResolvedSquads : resolveSquads,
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
          ...errors(400, 404),
        },
      }),
      validator("param", MissionParam),
      validator("query", HttpEmptyQuery),
      async (c) => {
        const session = await persistedMissionRouteSession(c.req.valid("param").missionID)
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
          ...errors(400, 404),
        },
      }),
      validator("param", MissionParam),
      validator("query", HttpEmptyQuery),
      async (c) => {
        const session = await persistedMissionRouteSession(c.req.valid("param").missionID)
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
          ...errors(400, 404),
        },
      }),
      validator("param", MissionParam),
      validator("query", HttpEmptyQuery),
      async (c) => {
        const session = await persistedMissionRouteSession(c.req.valid("param").missionID)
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
      validator("query", HttpEmptyQuery),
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
}

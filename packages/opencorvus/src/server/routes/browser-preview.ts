import { lazy } from "@opencorvus-ai/util/lazy"
import { Instance } from "@/project/instance"
import { Hono } from "hono"
import { describeRoute, resolver } from "hono-openapi"
import { validator } from "@/server/validator"
import z from "zod"
import {
  BrowserPreviewCaptureRequest,
  BrowserPreviewTargetNotFoundError,
  capturePersistedBrowserPreviewTarget,
} from "../../browser-preview/capture"
import {
  readBrowserPreviewEvidenceByID,
  findBrowserPreviewTargetByID,
  persistBrowserPreviewTarget,
  promoteBrowserPreviewTarget,
  publicBrowserPreviewEvidence,
  PublicBrowserPreviewEvidence,
  readBrowserPreviewEvidenceArtifact,
  readBrowserPreviewEvidenceCapture,
} from "../../browser-preview/persist"
import {
  BrowserPreviewTarget,
  resolveBrowserPreviewTarget,
} from "../../browser-preview/target"
import {
  browserPreviewUrlPolicyReason,
  canonicalBrowserPreviewUrl,
  previewLocalAuthority,
} from "../../browser-preview/url-identity"
import { BrowserPreviewVerification } from "../../browser-preview/verification"
import { BrowserPreviewViewportList } from "../../browser-preview/viewport"
import {
  BrowserPreviewRegionComparisonRequest,
  BrowserPreviewRegionComparisonResult,
  compareBrowserPreviewRegions,
} from "../../browser-preview/region-comparison"
import { browserPreviewTaskEvidenceRoot } from "../../browser-preview/task-evidence-root"
import { Task } from "@/engine/model-task"
import { HttpEmptyQuery } from "../query-schema"
import { NotFoundError } from "../../storage/db"
import { errors, namedErrorResponse } from "../error"

const BROWSER_PREVIEW_URL_PATTERN = new RegExp(
  `^\\s*(?:https?:\\/\\/[^\\s]+|${previewLocalAuthority.source}(?:[/?#][^\\s]*)?)\\s*$`,
  "i",
)

const BrowserPreviewTargetSelectionRequest = z.union([
  z
    .object({
      targetID: z.string().regex(/\S/, "Browser preview targetID must not be blank").trim().min(1),
    })
    .strict(),
  z
    .object({
      url: z
        .string()
        .regex(BROWSER_PREVIEW_URL_PATTERN, "Expected an HTTP(S) browser preview URL.")
        .min(1)
        .superRefine((value, ctx) => {
          const reason = browserPreviewUrlPolicyReason(value)
          if (reason) {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              message: reason,
            })
          }
        })
        .describe("HTTP(S) destination URL (non-zero port, no credentials) or local loopback shorthand (localhost / 127.0.0.1 / 0.0.0.0 / [::1] / [::])."),
      viewports: BrowserPreviewViewportList,
    })
    .strict(),
])

const TaskIDParam = Task.shape.id

export const BrowserPreviewRoutes = lazy(() =>
  new Hono()
    .get(
      "/task/:taskID/browser-preview",
      describeRoute({
        summary: "Resolve task browser preview target",
        description:
          "Resolve the saved Task target with verified page captures in latestEvidenceIDs and separate revision-scoped region results in latestComparisonEvidence.",
        operationId: "browserPreview.taskTarget",
        responses: {
          200: {
            description: "Browser preview target",
            content: {
              "application/json": {
                schema: resolver(BrowserPreviewTarget),
              },
            },
          },
          ...errors(400, 404),
          500: namedErrorResponse(
            "Browser preview target or evidence is corrupt",
            "BrowserPreviewTargetCorruptionError",
            "BrowserPreviewEvidenceCorruptionError",
          ),
        },
      }),
      validator(
        "param",
        z.object({
          taskID: TaskIDParam,
        }),
      ),
      validator("query", HttpEmptyQuery),
      async (c) => {
        const { taskID } = c.req.valid("param")
        const projectRoot = browserPreviewTaskEvidenceRoot(taskID)
        const target = await resolveBrowserPreviewTarget({
          signal: c.req.raw.signal,
          projectRoot,
          taskID,
        })
        return c.json(target)
      },
    )
    .get(
      "/task/:taskID/browser-preview/evidence/:evidenceID",
      describeRoute({
        summary: "Read browser preview verification evidence",
        description: "Return the persisted Playwright evidence artifact for a task-scoped browser preview target.",
        operationId: "browserPreview.readTaskEvidence",
        responses: {
          200: {
            description: "Persisted browser preview evidence",
            content: {
              "application/json": {
                schema: resolver(PublicBrowserPreviewEvidence),
              },
            },
          },
          ...errors(400, 404),
          500: namedErrorResponse(
            "Browser preview evidence capture is corrupt",
            "BrowserPreviewEvidenceCorruptionError",
          ),
        },
      }),
      validator("param", z.object({ taskID: TaskIDParam, evidenceID: z.string().min(1) })),
      validator("query", HttpEmptyQuery),
      async (c) => {
        const { taskID, evidenceID } = c.req.valid("param")
        const projectRoot = browserPreviewTaskEvidenceRoot(taskID)
        const loaded = await readBrowserPreviewEvidenceByID({
          projectRoot,
          taskID,
          evidenceID,
        })
        if (!loaded) throw new NotFoundError({ message: `Browser preview evidence not found: ${evidenceID}` })
        const captureAvailable = Boolean(loaded.captureRole && loaded.bytesByRole.has(loaded.captureRole))
        return c.json(publicBrowserPreviewEvidence(loaded.evidence, captureAvailable))
      },
    )
    .get(
      "/task/:taskID/browser-preview/evidence/:evidenceID/capture.png",
      describeRoute({
        summary: "Read browser preview evidence screenshot",
        description: "Return the persisted Playwright PNG screenshot for task-scoped browser preview evidence.",
        operationId: "browserPreview.readTaskEvidenceCapture",
        responses: {
          200: {
            description: "Persisted browser preview PNG screenshot",
            content: {
              "image/png": {
                schema: resolver(z.string().meta({ format: "binary" })),
              },
            },
          },
          ...errors(400, 404),
          500: namedErrorResponse(
            "Browser preview evidence artifact is corrupt",
            "BrowserPreviewEvidenceCorruptionError",
          ),
        },
      }),
      validator("param", z.object({ taskID: TaskIDParam, evidenceID: z.string().min(1) })),
      validator("query", HttpEmptyQuery),
      async (c) => {
        const { taskID, evidenceID } = c.req.valid("param")
        const projectRoot = browserPreviewTaskEvidenceRoot(taskID)
        const bytes = await readBrowserPreviewEvidenceCapture({
          projectRoot,
          taskID,
          evidenceID,
        })
        if (!bytes)
          throw new NotFoundError({ message: `Browser preview evidence capture not found: ${evidenceID}` })
        return new Response(bytes, {
          headers: {
            "content-type": "image/png",
            "cache-control": "no-store",
          },
        })
      },
    )
    .get(
      "/task/:taskID/browser-preview/evidence/:evidenceID/artifact/:artifactName",
      describeRoute({
        summary: "Read browser preview region comparison artifact",
        description:
          "Return a persisted source, implementation, side-by-side, or diff PNG for region comparison evidence.",
        operationId: "browserPreview.readTaskEvidenceArtifact",
        responses: {
          200: {
            description: "Persisted browser preview region comparison PNG artifact",
            content: {
              "image/png": {
                schema: resolver(z.string().meta({ format: "binary" })),
              },
            },
          },
          ...errors(400, 404),
          500: namedErrorResponse("Browser preview evidence is corrupt", "BrowserPreviewEvidenceCorruptionError"),
        },
      }),
      validator(
        "param",
        z.object({
          taskID: TaskIDParam,
          evidenceID: z.string().min(1),
          artifactName: z.enum(["source", "implementation", "side-by-side", "diff"]),
        }),
      ),
      validator("query", HttpEmptyQuery),
      async (c) => {
        const { taskID, evidenceID, artifactName } = c.req.valid("param")
        const projectRoot = browserPreviewTaskEvidenceRoot(taskID)
        const bytes = await readBrowserPreviewEvidenceArtifact({
          projectRoot,
          taskID,
          evidenceID,
          artifactName,
        })
        if (!bytes)
          throw new NotFoundError({
            message: `Browser preview evidence artifact not found: ${evidenceID}/${artifactName}`,
          })
        return new Response(bytes, {
          headers: {
            "content-type": "image/png",
            "cache-control": "no-store",
          },
        })
      },
    )
    .put(
      "/task/:taskID/browser-preview/target",
      describeRoute({
        summary: "Set task browser preview target",
        description:
          "Promote an existing task browser preview target artifact or persist an operator-entered HTTP(S) URL with its explicit task viewport contract.",
        operationId: "browserPreview.selectTaskTarget",
        responses: {
          200: {
            description: "Persisted browser preview target",
            content: {
              "application/json": {
                schema: resolver(BrowserPreviewTarget),
              },
            },
          },
          ...errors(400, 404),
          500: namedErrorResponse("Browser preview target is corrupt", "BrowserPreviewTargetCorruptionError"),
        },
      }),
      validator("param", z.object({ taskID: TaskIDParam })),
      validator("query", HttpEmptyQuery),
      validator("json", BrowserPreviewTargetSelectionRequest),
      async (c) => {
        const { taskID } = c.req.valid("param")
        const body = c.req.valid("json")
        const projectRoot = browserPreviewTaskEvidenceRoot(taskID)
        if ("url" in body) {
          const url = canonicalBrowserPreviewUrl(body.url)!
          await persistBrowserPreviewTarget({ taskID, url, viewports: body.viewports, signal: c.req.raw.signal })
        } else {
          const targetID = body.targetID
          const persisted = await promoteBrowserPreviewTarget({ taskID, targetID, signal: c.req.raw.signal })
          if (!persisted) throw new NotFoundError({ message: `Browser preview target not found: ${targetID}` })
        }
        return c.json(await resolveBrowserPreviewTarget({ projectRoot, taskID, signal: c.req.raw.signal }))
      },
    )
    .post(
      "/task/:taskID/browser-preview/capture",
      describeRoute({
        summary: "Capture browser preview verification evidence",
        description:
          "Capture Playwright-backed screenshot evidence for the task-scoped browser preview target and persist the evidence artifact.",
        operationId: "browserPreview.captureTaskTarget",
        responses: {
          200: {
            description: "Browser preview verification result",
            content: {
              "application/json": {
                schema: resolver(BrowserPreviewVerification),
              },
            },
          },
          ...errors(400, 404),
          500: namedErrorResponse("Browser preview target is corrupt", "BrowserPreviewTargetCorruptionError"),
        },
      }),
      validator("param", z.object({ taskID: TaskIDParam })),
      validator("query", HttpEmptyQuery),
      validator("json", BrowserPreviewCaptureRequest),
      async (c) => {
        const { taskID } = c.req.valid("param")
        const body = c.req.valid("json")
        try {
          return c.json(
            await capturePersistedBrowserPreviewTarget({
              taskID,
              targetID: body.targetID,
              viewportIDs: body.viewportIDs,
              signal: c.req.raw.signal,
            }),
          )
        } catch (error) {
          if (error instanceof BrowserPreviewTargetNotFoundError) {
            throw new NotFoundError({ message: error.message })
          }
          throw error
        }
      },
    )
    .post(
      "/task/:taskID/browser-preview/compare",
      describeRoute({
        summary: "Compare browser preview regions against source visual evidence",
        description:
          "Capture task-scoped local regions from the persisted preview target and persist source/local side-by-side comparison artifacts.",
        operationId: "browserPreview.compareTaskTargetRegions",
        responses: {
          200: {
            description: "Browser preview region comparison result",
            content: {
              "application/json": {
                schema: resolver(BrowserPreviewRegionComparisonResult),
              },
            },
          },
          ...errors(400, 404),
          500: namedErrorResponse("Browser preview target is corrupt", "BrowserPreviewTargetCorruptionError"),
        },
      }),
      validator("param", z.object({ taskID: TaskIDParam })),
      validator("query", HttpEmptyQuery),
      validator("json", BrowserPreviewRegionComparisonRequest),
      async (c) => {
        const { taskID } = c.req.valid("param")
        const body = c.req.valid("json")
        const projectRoot = browserPreviewTaskEvidenceRoot(taskID)
        const target = findBrowserPreviewTargetByID({ taskID, targetID: body.targetID })
        if (!target) throw new NotFoundError({ message: `Browser preview target not found: ${body.targetID}` })
        const result = await compareBrowserPreviewRegions({
          projectID: Instance.project.id,
          projectRoot,
          taskID,
          targetID: body.targetID,
          bindings: body.inlineBindings,
          includeDiff: body.output.include_diff,
          signal: c.req.raw.signal,
        })
        return c.json(result)
      },
    ),
)

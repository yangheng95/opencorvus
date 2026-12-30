import { Hono } from "hono"
import { describeRoute, resolver } from "hono-openapi"
import z from "zod"
import {
  ArtifactSpaceCategory,
  ArtifactSpaceItem,
  ArtifactSpaceOwnerKind,
  ArtifactSpacePage,
  ArtifactSpacePinInput,
  ArtifactSpacePinResult,
  ArtifactSpaceSort,
  ArtifactSpaceSourceKind,
} from "@opencorvus-ai/transport-protocol"
import { ArtifactSpace } from "@/artifact-space"
import { PersistedProjectContext } from "@/server/persisted-project-context"
import { selectProjectDirectory } from "@/server/directory"
import { validator } from "@/server/validator"
import { errors } from "../error"
import { HttpCursorTime, HttpEmptyQuery, HttpQueryBoolean, httpQueryLimit } from "../query-schema"

const ArtifactSpaceScopeQuerySchema = z
  .object({
    directory: z
      .string()
      .refine((value) => value.trim().length > 0, "Expected a non-blank project directory")
      .optional(),
    projectID: z
      .string()
      .min(1)
      .refine((value) => value.trim().length > 0, "Expected a non-blank project ID")
      .optional(),
  })
  .strict()

const ArtifactSpaceListQuerySchema = z
  .object({
    ...ArtifactSpaceScopeQuerySchema.shape,
    category: ArtifactSpaceCategory.optional(),
    ownerKind: ArtifactSpaceOwnerKind.optional(),
    sourceKind: ArtifactSpaceSourceKind.optional(),
    pinnedOnly: HttpQueryBoolean.optional(),
    includeArchived: HttpQueryBoolean.optional(),
    includeForkCopies: HttpQueryBoolean.optional(),
    includeScreenshots: HttpQueryBoolean.optional(),
    search: z.string().optional(),
    sort: ArtifactSpaceSort.optional(),
    limit: httpQueryLimit(100).optional(),
    cursorPinned: HttpQueryBoolean.optional(),
    cursorTime: HttpCursorTime.optional(),
    cursorName: z.string().optional(),
    cursorID: z
      .string()
      .refine((id) => id.trim().length > 0, "Expected an Artifact Space cursor ID")
      .optional(),
  })
  .strict()
  .transform((value, ctx) => {
    const hasCursor =
      value.cursorPinned !== undefined ||
      value.cursorTime !== undefined ||
      value.cursorName !== undefined ||
      value.cursorID !== undefined
    if (!hasCursor) {
      return { ...value, cursor: undefined }
    }
    if (value.sort !== "name" && value.cursorName !== undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["cursorName"],
        message: 'cursorName is only supported with sort="name"',
      })
    }
    const requiredKeys =
      value.sort === "name"
        ? (["cursorPinned", "cursorTime", "cursorName", "cursorID"] as const)
        : (["cursorPinned", "cursorTime", "cursorID"] as const)
    let missingAny = false
    for (const key of requiredKeys) {
      if (value[key] === undefined) {
        missingAny = true
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: [key],
          message:
            key === "cursorName"
              ? 'Pagination with sort="name" requires cursorName'
              : `${requiredKeys.join(", ")} must be supplied together`,
        })
      }
    }
    if (missingAny || (value.sort !== "name" && value.cursorName !== undefined)) {
      return z.NEVER
    }
    return {
      ...value,
      cursor: {
        pinned: value.cursorPinned!,
        time: value.cursorTime!,
        ...(value.sort === "name" ? { name: value.cursorName! } : {}),
        id: value.cursorID!,
      },
    }
  })

export function ArtifactSpaceRoutes() {
  return new Hono()
    .get(
      "/artifacts",
      describeRoute({
        summary: "List aggregated Artifact Space entries",
        description:
          "Query generated interactive artifacts, Office deliverables, Task artifact resources, and assistant-created files across registered projects or within one project directory, with category/project facets and compound cursor pagination.",
        operationId: "space.listArtifacts",
        responses: {
          200: {
            description: "Aggregated Artifact Space page with facets and next cursor",
            content: {
              "application/json": {
                schema: resolver(ArtifactSpacePage),
              },
            },
          },
          ...errors(400),
        },
      }),
      validator("query", ArtifactSpaceListQuerySchema),
      (c) => {
        const query = c.req.valid("query")
        const directory = selectProjectDirectory({
          queryDirectory: query.directory,
          queryDirectories: c.req.queries("directory"),
          headerDirectory: c.req.header("x-opencorvus-directory"),
        })
        c.header("Cache-Control", "no-store")
        return c.json(
          ArtifactSpace.list({
            directory,
            projectID: query.projectID,
            category: query.category,
            ownerKind: query.ownerKind,
            sourceKind: query.sourceKind,
            pinnedOnly: query.pinnedOnly,
            includeArchived: query.includeArchived,
            includeForkCopies: query.includeForkCopies,
            includeScreenshots: query.includeScreenshots,
            search: query.search,
            sort: query.sort,
            limit: query.limit,
            cursor: query.cursor,
          }),
        )
      },
    )
    .get(
      "/artifacts/:entryID",
      describeRoute({
        summary: "Read one Artifact Space entry metadata record",
        description:
          "Read exact metadata, provenance, cover thumbnail URL, and authoritative opener/download locators for a single Artifact Space entry. Omit directory/projectID for the global gallery, or pass an explicit project scope to enforce project-bounded lookup (404 when out of scope).",
        operationId: "space.getArtifact",
        responses: {
          200: {
            description: "Artifact Space entry",
            content: {
              "application/json": {
                schema: resolver(ArtifactSpaceItem),
              },
            },
          },
          ...errors(400, 404),
        },
      }),
      validator("param", z.object({ entryID: z.string().min(1) })),
      validator("query", ArtifactSpaceScopeQuerySchema),
      (c) => {
        const { entryID } = c.req.valid("param")
        const query = c.req.valid("query")
        const directory = selectProjectDirectory({
          queryDirectory: query.directory,
          queryDirectories: c.req.queries("directory"),
          headerDirectory: c.req.header("x-opencorvus-directory"),
        })
        c.header("Cache-Control", "no-store")
        return c.json(ArtifactSpace.get(entryID, { directory, projectID: query.projectID }))
      },
    )
    .patch(
      "/artifacts/:entryID/pin",
      describeRoute({
        summary: "Pin or unpin an Artifact Space entry",
        description:
          "Persist user pin state for one Artifact Space entry owned by the active project directory.",
        operationId: "space.setArtifactPin",
        responses: {
          200: {
            description: "Updated pin state",
            content: {
              "application/json": {
                schema: resolver(ArtifactSpacePinResult),
              },
            },
          },
          ...errors(400, 404),
        },
      }),
      validator("param", z.object({ entryID: z.string().min(1) })),
      validator("query", HttpEmptyQuery),
      validator("json", ArtifactSpacePinInput),
      (c) => {
        const { entryID } = c.req.valid("param")
        const { pinned } = c.req.valid("json")
        return c.json(
          ArtifactSpace.setPin({
            entryID,
            projectID: PersistedProjectContext.currentProject().id,
            directory: PersistedProjectContext.currentDirectory(),
            pinned,
          }),
        )
      },
    )
}

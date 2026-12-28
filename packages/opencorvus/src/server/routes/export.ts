import { Session } from "@/session"
import { Message } from "@/session/message"
import { findInteractiveArtifact } from "@/interactive-artifact/persist"
import { InteractiveArtifactRecord } from "@/interactive-artifact/schema"
import { Hono } from "hono"
import { describeRoute, resolver } from "hono-openapi"
import { validator } from "@/server/validator"
import z from "zod"
import { errors } from "../error"
import { HttpEmptyQuery } from "../query-schema"
import { lazy } from "@opencorvus-ai/util/lazy"
import { PersistedProjectContext } from "@/server/persisted-project-context"
import { Identifier } from "@/id/id"

/**
 * Export routes only expose session transcript export. Task JSON/archive
 * export and task archive import were retired with the overlay entry point.
 */
const ExportSessionResponseSchema = z
  .object({
    session: Session.Info.pick({ id: true, title: true, time: true }).extend({
      lastSettledAt: z.number().int().positive().optional().describe("Latest completed non-summary assistant message, in Unix milliseconds"),
    }).strict(),
    messages: Message.WithParts.array(),
    artifacts: InteractiveArtifactRecord.array().optional(),
  })
  .strict()
  .meta({ ref: "ExportSessionResponse" })

export const ExportRoutes = lazy(() =>
  new Hono().get(
    "/session/:sessionID",
    describeRoute({
      summary: "Export session messages",
      operationId: "export.session",
      responses: {
        200: {
          description: "Session metadata and messages",
          content: {
            "application/json": {
              schema: resolver(ExportSessionResponseSchema),
            },
          },
        },
        ...errors(400, 404),
      },
    }),
    validator("param", z.object({ sessionID: Identifier.schema("session") })),
    validator("query", HttpEmptyQuery),
    async (c) => {
      const sessionID = c.req.valid("param").sessionID
      const session = await Session.assertLineageInProject({
        sessionID,
        projectID: PersistedProjectContext.currentProject().id,
      })
      const messages = await Session.messages({ sessionID })
      const artifacts: InteractiveArtifactRecord[] = []
      const seenArtifacts = new Set<string>()
      let lastSettledAt: number | undefined
      for (const { info, parts } of messages) {
        // Apply the Work Ledger settlement rule to this exact exported transcript.
        if (info.role === "assistant" && !info.summary && info.time.completed !== undefined) {
          const settledAt = Math.trunc(info.time.completed)
          if (Number.isFinite(settledAt) && settledAt > (lastSettledAt ?? 0)) lastSettledAt = settledAt
        }
        for (const part of parts) {
          if (part.type !== "interactive-artifact" || seenArtifacts.has(part.artifactID)) continue
          seenArtifacts.add(part.artifactID)
          const record = findInteractiveArtifact({
            sessionID,
            artifactID: part.artifactID,
            projectID: session.projectID,
          })
          if (record) artifacts.push(record)
        }
      }

      return c.json({
        session: {
          id: session.id,
          title: session.title,
          time: session.time,
          lastSettledAt,
        },
        messages,
        ...(artifacts.length > 0 ? { artifacts } : {}),
      })
    },
  ),
)

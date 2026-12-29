import { Hono } from "hono"
import { ComputerOwnershipInput, nativeControlPeer } from "../native-control-peer"
import { describeRoute, resolver } from "hono-openapi"
import { validator } from "@/server/validator"
import { HttpEmptyQuery } from "../query-schema"
import { z } from "zod"
import { ComputerErrorCodeSchema, ComputerUseError, WindowIdSchema } from "@/computer-use/protocol"
import { getComputerUseService } from "@/computer-use/service"
import { ComputerHealthReport } from "@/computer-use/backend"
import { BAD_REQUEST_SCHEMA, errors, operatorErrorBody, operatorErrorSchema } from "../error"

const ComputerFailure = operatorErrorSchema(ComputerErrorCodeSchema, "ComputerOperationError")

function computerErrors() {
  return {
    ...errors(500),
    400: {
      description: "Invalid request or computer operation failure",
      content: { "application/json": { schema: resolver(z.union([BAD_REQUEST_SCHEMA, ComputerFailure])) } },
    },
  }
}

function computerFailure(error: ComputerUseError) {
  return operatorErrorBody({ code: error.code, message: error.message, details: error.details })
}

const ComputerOwnershipResponse = z
  .object({
    sessionId: z.string(),
    ownerSessionID: z.string(),
    ownership: z.enum(["human", "agent"]),
    effectiveScope: z.enum(["window", "desktop"]),
    desktopUnlocked: z.boolean(),
    driverVersion: z.string(),
    activeTarget: z
      .object({
        pid: z.number(),
        windowId: WindowIdSchema,
        appName: z.string(),
        title: z.string(),
      })
      .optional(),
    desktopPreserved: z.literal(true).optional(),
    freshObservationRequired: z.literal(true).optional(),
  })
  .strict()

export function ComputerRoutes() {
  return new Hono()
    .get(
      "/health",
      describeRoute({
        summary: "Inspect Computer Use discovery, capture and control readiness",
        operationId: "computer.health",
        responses: {
          200: {
            description: "Driver health report",
            content: { "application/json": { schema: resolver(ComputerHealthReport) } },
          },
          ...computerErrors(),
        },
      }),
      validator("query", HttpEmptyQuery),
      async (c) => {
        try {
          return c.json(await getComputerUseService().health())
        } catch (error) {
          if (error instanceof ComputerUseError) return c.json(computerFailure(error), 400)
          throw error
        }
      },
    )
    .post(
      "/status",
      describeRoute({
        summary: "Get Computer desktop ownership",
        description: "Read the host-owned native Computer session identity, scope, and current input owner.",
        operationId: "computer.status",
        responses: {
          200: {
            description: "Current Computer ownership",
            content: { "application/json": { schema: resolver(ComputerOwnershipResponse) } },
          },
          ...computerErrors(),
        },
      }),
      validator("query", HttpEmptyQuery),
      validator("json", ComputerOwnershipInput),
      async (c) => {
        const input = c.req.valid("json")
        const peer = await nativeControlPeer(c.req.raw, { kind: "computer", action: "status", ...input })
        if (peer) return peer
        try {
          return c.json(getComputerUseService().statusForConversation(input.sessionID, input.computerID))
        } catch (error) {
          if (error instanceof ComputerUseError) return c.json(computerFailure(error), 400)
          throw error
        }
      },
    )
    .post(
      "/takeover",
      describeRoute({
        summary: "Take over the current desktop",
        description: "Revoke the active agent Computer run while preserving desktop windows for human control.",
        operationId: "computer.takeover",
        responses: {
          200: {
            description: "Human Computer ownership",
            content: { "application/json": { schema: resolver(ComputerOwnershipResponse) } },
          },
          ...computerErrors(),
        },
      }),
      validator("query", HttpEmptyQuery),
      validator("json", ComputerOwnershipInput),
      async (c) => {
        const input = c.req.valid("json")
        const peer = await nativeControlPeer(c.req.raw, { kind: "computer", action: "takeover", ...input })
        if (peer) return peer
        try {
          return c.json(await getComputerUseService().takeover(input.sessionID, input.computerID))
        } catch (error) {
          if (error instanceof ComputerUseError) return c.json(computerFailure(error), 400)
          throw error
        }
      },
    )
    .post(
      "/return",
      describeRoute({
        summary: "Return desktop control to Agent automation",
        description: "Re-enable agent Computer control; requires a fresh observation before any input.",
        operationId: "computer.return",
        responses: {
          200: {
            description: "New Agent Computer ownership",
            content: { "application/json": { schema: resolver(ComputerOwnershipResponse) } },
          },
          ...computerErrors(),
        },
      }),
      validator("query", HttpEmptyQuery),
      validator("json", ComputerOwnershipInput),
      async (c) => {
        const input = c.req.valid("json")
        const peer = await nativeControlPeer(c.req.raw, { kind: "computer", action: "return", ...input })
        if (peer) return peer
        try {
          return c.json(getComputerUseService().returnControl(input.sessionID, input.computerID))
        } catch (error) {
          if (error instanceof ComputerUseError) return c.json(computerFailure(error), 400)
          throw error
        }
      },
    )
}

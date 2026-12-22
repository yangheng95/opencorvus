import { Hono } from "hono"
import { nativeControlPeer } from "../native-control-peer"
import { describeRoute, resolver } from "hono-openapi"
import { validator } from "@/server/validator"
import { z } from "zod"
import { ComputerUseError, WindowIdSchema } from "@/computer-use/protocol"
import { getComputerUseService } from "@/computer-use/service"
import { badRequestBody, errors } from "../error"

const ComputerHealthReport = z.looseObject({
  schema_version: z.string(),
  driver_version: z.string(),
  platform: z.string(),
  overall: z.string(),
  build: z.looseObject({
    version: z.string(),
    git_sha: z.string(),
    exe_sha256: z.string(),
  }),
  checks: z.array(z.looseObject({
    name: z.string(),
    status: z.string(),
    message: z.string(),
    data: z.unknown().optional(),
  })),
}).meta({ ref: "ComputerHealthReport" })

const ComputerOwnershipInput = z
  .object({
    sessionID: z.string().trim().min(1),
    computerID: z.string().trim().min(1).optional(),
    displayID: z.string().trim().min(1).optional(),
  })
  .strict()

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
        summary: "Inspect native Computer Use driver health and OS permissions",
        operationId: "computer.health",
        responses: {
          200: {
            description: "Driver health report",
            content: { "application/json": { schema: resolver(ComputerHealthReport) } },
          },
          ...errors(400, 500),
        },
      }),
      async (c) => {
        try {
          const result = await getComputerUseService().session("health-probe", { action: "health" })
          return c.json(ComputerHealthReport.parse(JSON.parse(result.output)))
        } catch (error) {
          if (error instanceof ComputerUseError) return c.json(badRequestBody(error.message), 400)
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
          ...errors(400, 500),
        },
      }),
      validator("json", ComputerOwnershipInput),
      async (c) => {
        const input = c.req.valid("json")
        const peer = await nativeControlPeer(c.req.raw, { kind: "computer", action: "status", ...input })
        if (peer) return peer
        try {
          return c.json(getComputerUseService().statusForConversation(input.sessionID, input.computerID))
        } catch (error) {
          if (error instanceof ComputerUseError) return c.json(badRequestBody(error.message, [error]), 400)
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
          ...errors(400, 500),
        },
      }),
      validator("json", ComputerOwnershipInput),
      async (c) => {
        const input = c.req.valid("json")
        const peer = await nativeControlPeer(c.req.raw, { kind: "computer", action: "takeover", ...input })
        if (peer) return peer
        try {
          return c.json(await getComputerUseService().takeover(input.sessionID, input.computerID))
        } catch (error) {
          if (error instanceof ComputerUseError) return c.json(badRequestBody(error.message, [error]), 400)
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
          ...errors(400, 500),
        },
      }),
      validator("json", ComputerOwnershipInput),
      async (c) => {
        const input = c.req.valid("json")
        const peer = await nativeControlPeer(c.req.raw, { kind: "computer", action: "return", ...input })
        if (peer) return peer
        try {
          return c.json(getComputerUseService().returnControl(input.sessionID, input.computerID))
        } catch (error) {
          if (error instanceof ComputerUseError) return c.json(badRequestBody(error.message, [error]), 400)
          throw error
        }
      },
    )
}

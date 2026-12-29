import { PermissionAuthority } from "@/permission/authority"
import { classifyPermissionReplyDisposition } from "@/permission/authority-contracts"
import { Plugin } from "@/plugin"
import { Hono } from "hono"
import { describeRoute, resolver } from "hono-openapi"
import { validator, validateOptionalJsonRequestBody } from "@/server/validator"
import z from "zod"
import { errors, namedErrorResponse, PermissionDecisionBadRequest } from "../error"
import { HttpEmptyQuery } from "../query-schema"
import { lazy } from "@opencorvus-ai/util/lazy"

export const PermissionRoutes = lazy(() =>
  new Hono()
    .post(
      "/:requestID/reply",
      describeRoute({
        summary: "Decide a pending permission request",
        description:
          "Commit an operator decision against the single-slot permission ledger. Idempotent winner-resolution contract: returns HTTP 200 with the authoritative winning Resolution (including outcomeStatus for resolved, cancelled, or stale requests) and sets x-opencorvus-permission-disposition to committed, replayed, conflict, cancelled, or stale.",
        operationId: "permission.reply",
        responses: {
          200: {
            description: "Authoritative permission resolution (check x-opencorvus-permission-disposition for committed, replayed, conflict, cancelled, or stale)",
            content: { "application/json": { schema: resolver(PermissionAuthority.Resolution) } },
          },
          400: PermissionDecisionBadRequest,
          404: namedErrorResponse(
            "Permission request or harness service not found",
            "NotFoundError",
            "PluginServiceNotFoundError",
          ),
        },
      }),
      validator("param", z.object({ requestID: PermissionAuthority.Identity })),
      validator("query", HttpEmptyQuery),
      validator("json", PermissionAuthority.UserReply.omit({ requestID: true, userInput: true }).strict()),
      async (c) => {
        const requestID = c.req.valid("param").requestID
        const input = c.req.valid("json")
        const userInput = {
          surface: "http.permission",
          text: input.message?.trim() || `Permission decision: ${input.decision}`,
          structured: { decision: input.decision },
        }
        const target = PermissionAuthority.requireRequest(requestID)
        let resolution: PermissionAuthority.Resolution
        let disposition: string
        try {
          const port = await Plugin.openHarnessPort(target.sessionID)
          const receipt = await port.submit({
            type: "permission_reply",
            requestID,
            decision: input.decision,
            ...(input.actorID ? { actorID: input.actorID } : {}),
            ...(input.message ? { message: input.message } : {}),
            userInput,
          })
          resolution = receipt.detail?.resolution as PermissionAuthority.Resolution
          disposition =
            typeof receipt.detail?.disposition === "string"
              ? receipt.detail.disposition
              : classifyPermissionReplyDisposition(input.decision, resolution)
        } catch (error) {
          // Physical session deletion retains permission audit rows (`authorizationAuditRetained: true`).
          // Preserve the idempotent winner-resolution contract when the ledger already holds a terminal outcome.
          const { NotFoundError } = await import("@/storage/db")
          if (!NotFoundError.isInstance(error)) throw error
          const settled = await PermissionAuthority.replyUserWithOutcome({
            requestID,
            decision: input.decision,
            ...(input.actorID ? { actorID: input.actorID } : {}),
            ...(input.message ? { message: input.message } : {}),
            userInput,
          })
          resolution = settled.resolution
          disposition = classifyPermissionReplyDisposition(input.decision, resolution, settled.won)
        }
        c.header("x-opencorvus-permission-disposition", disposition)
        return c.json(resolution)
      },
    )
    .get(
      "/",
      describeRoute({
        summary: "List durable pending permission requests",
        operationId: "permission.list",
        responses: {
          200: {
            description: "Pending permission requests",
            content: { "application/json": { schema: resolver(PermissionAuthority.Request.array()) } },
          },
          ...errors(400),
        },
      }),
      validator("query", HttpEmptyQuery),
      async (c) => c.json(await PermissionAuthority.list()),
    )
    .get(
      "/history",
      describeRoute({
        summary: "List permission ledger history",
        operationId: "permission.history",
        responses: {
          200: {
            description: "Append-only permission ledger",
            content: { "application/json": { schema: resolver(PermissionAuthority.LedgerEvent.array()) } },
          },
          ...errors(400),
        },
      }),
      validator("query", HttpEmptyQuery),
      async (c) => c.json(await PermissionAuthority.history()),
    )
    .get(
      "/grants",
      describeRoute({
        summary: "List active permission grants",
        operationId: "permission.grants",
        responses: {
          200: {
            description: "Active exact-scope grants",
            content: { "application/json": { schema: resolver(PermissionAuthority.LedgerEvent.array()) } },
          },
          ...errors(400),
        },
      }),
      validator("query", HttpEmptyQuery),
      async (c) => c.json(await PermissionAuthority.grants()),
    )
    .post(
      "/grants/:grantID/revoke",
      describeRoute({
        summary: "Revoke an active permission grant",
        operationId: "permission.revoke",
        responses: {
          200: { description: "Grant revoked", content: { "application/json": { schema: resolver(z.boolean()) } } },
          ...errors(400, 404),
        },
      }),
      validator("param", z.object({ grantID: PermissionAuthority.Identity })),
      validator("query", HttpEmptyQuery),
      async (c) => {
        await validateOptionalJsonRequestBody(c.req.raw, z.object({}).strict())
        await PermissionAuthority.revoke(c.req.valid("param").grantID)
        return c.json(true)
      },
    ),
)

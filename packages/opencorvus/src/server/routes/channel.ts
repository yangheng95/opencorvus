import { DeliveryCommand, DeliveryResponse, operateDelivery } from "@/channel/ingress/delivery"
import { Hono } from "hono"
import { describeRoute, resolver } from "hono-openapi"
import { validateEmptyOptionalJsonBody, validator } from "@/server/validator"
import { Config } from "@/config/config"
import {
  ChannelBindingTargetUnavailableError,
  ChannelIngress,
  ChannelIngressInput,
  ChannelIngressResult,
  ChannelIngressConflict,
  ChannelIngressInspection,
  ChannelIngressInspectionQuery,
} from "@/channel/ingress"
import { ChannelIngressValidationError } from "@/channel/ingress/schema"
import { ControlProviderError } from "@/control/message"
import { ChannelId } from "@/channel/catalog"
import { ChannelRegistry } from "@/channel/registry"
import { ChannelSupervisor } from "@/channel/supervisor"
import { ChannelAttachment } from "@/channel/attachment"
import { AttachmentStore } from "@/storage/attachment-store"
import { lazy } from "@opencorvus-ai/util/lazy"
import {
  badRequestOrNamedErrorResponse,
  committedConfigReceiptSchema,
  errors,
  namedErrorResponse,
  STORED_CONFIG_CONFLICT_ERROR_NAMES,
  StoredConfigConflictResponse,
} from "../error"
import { HttpEmptyQuery } from "../query-schema"
import { resolveIdempotentRequestID } from "../error-handler"
import { formatContentDisposition } from "../content-disposition"
import z from "zod"
import { NotFoundError } from "../../storage/db"

const ChannelRuntimeSnapshot = z.object({
  status: ChannelRegistry.Info.shape.runtime_status,
  detail: z.string(),
  channels: z.array(z.string()),
  logs: z.array(z.string()),
  running: z.boolean(),
}).meta({ ref: "ChannelRuntimeSnapshot" })

export const ChannelIngressErrorResponses = {
  400: badRequestOrNamedErrorResponse(
    "Invalid channel message request, destination address, attachment, or unavailable provider model",
    ChannelIngressValidationError.Schema,
    "ProviderModelNotFoundError",
    "ConfigCandidateValidationError",
    "MissingModelConfigError",
  ),
  404: namedErrorResponse("Task not found in the current project", "NotFoundError"),
  409: namedErrorResponse(
    "The original outcome is unknown, still processing, has a different payload, or belongs to a conflicting project, channel binding, or control request",
    ChannelIngressConflict,
    "ControlMessageRequestConflictError",
    "ControlExecutionInterruptedError",
  ),
  410: namedErrorResponse(
    "Bound task or accepted control conversation is no longer available",
    ChannelBindingTargetUnavailableError.Schema,
    "ControlMessageOwnerDeletedError",
  ),
  422: namedErrorResponse(
    "Invalid or unreadable image attachment",
    AttachmentStore.InvalidImageError.Schema,
  ),
  502: namedErrorResponse(
    "Upstream provider failed while handling channel control message",
    ControlProviderError.Schema,
  ),
}

export const ChannelRoutes = lazy(() =>
  new Hono()
    .get(
      "/",
      describeRoute({
        summary: "List channels",
        description: "Get available channel integrations, configuration status, and runtime status.",
        operationId: "channel.list",
        responses: {
          200: {
            description: "List of channels",
            content: {
              "application/json": {
                schema: resolver(ChannelRegistry.Info.array()),
              },
            },
          },
          ...errors(400),
          409: StoredConfigConflictResponse,
        },
      }),
      validator("query", z.object({}).strict()),
      async (c) => {
        return c.json(await ChannelRegistry.list())
      },
    )
    .get(
      "/message/:platform/:requestID",
      describeRoute({
        summary: "Read original channel ingress evidence",
        description:
          "Inspect the retained input, effect and outcome JSON as original byte pages, with bounded causal source history.",
        operationId: "channel.messageInspect",
        responses: {
          200: {
            description: "Original ingress evidence",
            content: { "application/json": { schema: resolver(ChannelIngressInspection) } },
          },
          ...errors(400, 404),
        },
      }),
      validator("param", z.object({ platform: ChannelId, requestID: ChannelIngressInput.shape.request_id })),
      validator("query", ChannelIngressInspectionQuery),
      (c) => c.json(ChannelIngress.inspect({ ...c.req.valid("param"), ...c.req.valid("query") })),
    )
    .post(
      "/attachment",
      describeRoute({
        summary: "Create a temporary channel attachment URL",
        description:
          "Store a temporary attachment and return a signed public URL for channels that require remote image URLs.",
        operationId: "channel.attachment.create",
        responses: {
          200: {
            description: "Attachment created",
            content: {
              "application/json": {
                schema: resolver(
                  z.object({
                    id: z.string(),
                    url: z.string(),
                    mime: z.string(),
                    filename: z.string(),
                    expires_at: z.number(),
                  }),
                ),
              },
            },
          },
          400: badRequestOrNamedErrorResponse(
            "Invalid attachment or missing public URL configuration",
            ChannelAttachment.ConfigError.Schema,
          ),
        },
      }),
      validator("query", HttpEmptyQuery),
      validator("json", ChannelAttachment.Input),
      async (c) => {
        return c.json(await ChannelAttachment.create(c.req.valid("json")))
      },
    )
    .get(
      "/attachment/:id",
      describeRoute({
        summary: "Read a temporary channel attachment",
        description: "Read a previously created temporary channel attachment by signed URL.",
        operationId: "channel.attachment.get",
        responses: {
          200: {
            description:
              "Attachment bytes. Responses retain the original uploaded media type in Content-Type and stream raw bytes.",
            content: {
              "application/octet-stream": {
                schema: {
                  type: "string",
                  format: "binary",
                  description: "Raw attachment bytes when served as binary octet-stream.",
                },
              },
              "*/*": {
                schema: {
                  type: "string",
                  format: "binary",
                  description: "Raw attachment bytes served with the original attachment media type.",
                },
              },
            },
          },
          ...errors(400, 404),
        },
      }),
      validator(
        "query",
        z
          .object({
            e: z
              .string()
              .optional()
              .meta({ description: "Expiry the signature covers; the URL is unauthorized once it passes." }),
            s: z.string().optional().meta({ description: "Signature authorizing this attachment read." }),
          })
          .strict(),
      ),
      async (c) => {
        const id = c.req.param("id")
        const signature = c.req.valid("query")
        if (!(await ChannelAttachment.authorize(id, signature.e ?? null, signature.s ?? null))) {
          throw new NotFoundError({ message: `Channel attachment not found: ${id}` })
        }
        const file = await ChannelAttachment.get(id)
        if (!file) throw new NotFoundError({ message: `Channel attachment not found: ${id}` })
        const maxAge = Math.max(0, Math.floor((file.expires_at - Date.now()) / 1000))
        const baseMime = file.mime.split(";")[0]?.trim().toLowerCase() ?? ""
        const inlineSafe =
          baseMime === "image/png" || baseMime === "image/jpeg" || baseMime === "image/webp" || baseMime === "image/gif"
        return new Response(file.bytes, {
          headers: {
            "content-type": file.mime,
            "content-disposition": formatContentDisposition(inlineSafe ? "inline" : "attachment", file.filename),
            "x-content-type-options": "nosniff",
            "content-security-policy": "default-src 'none'; sandbox",
            "cache-control": `public, max-age=${maxAge}`,
          },
        })
      },
    )
    .post(
      "/message",
      describeRoute({
        summary: "Handle channel message",
        description: "Bridge an external channel message into the task board and panel control workflow.",
        operationId: "channel.message",
        responses: {
          200: {
            description: "Message handled",
            content: {
              "application/json": {
                schema: resolver(ChannelIngressResult),
              },
            },
          },
          ...ChannelIngressErrorResponses,
        },
      }),
      validator("query", HttpEmptyQuery),
      validator("json", ChannelIngressInput),
      async (c) => {
        const input = c.req.valid("json")
        resolveIdempotentRequestID(c, input.request_id)
        return c.json(await ChannelIngress.message(input))
      },
    )
    .post(
      "/delivery",
      describeRoute({
        summary: "Reconcile channel delivery parts",
        description: "Read ordered project delivery heads, claim a send, or record an exact attempt's provider outcome.",
        operationId: "channel.delivery",
        responses: {
          200: {description:"Delivery operation result",content:{"application/json":{schema:resolver(DeliveryResponse)}}},
          400: badRequestOrNamedErrorResponse(
            "Invalid channel delivery command or destination address",
            ChannelIngress.ChannelIngressValidationError.Schema,
          ),
        },
      }),
      validator("query", HttpEmptyQuery),
      validator("json",DeliveryCommand),
      c=>c.json(operateDelivery(c.req.valid("json"))),
    )
    .get(
      "/runtime",
      describeRoute({
        summary: "Get managed channel runtime",
        description: "Get managed channel runtime status for configured channel integrations.",
        operationId: "channel.runtime",
        responses: {
          200: {
            description: "Channel runtime status",
            content: {
              "application/json": {
                schema: resolver(ChannelRuntimeSnapshot),
              },
            },
          },
          ...errors(400),
        },
      }),
      validator("query", z.object({}).strict()),
      async (c) => {
        const current = await ChannelSupervisor.status()
        return c.json(current)
      },
    )
    .post(
      "/runtime/restart",
      describeRoute({
        summary: "Restart managed channel runtime",
        description: "Restart the managed channel runtime with the current config.",
        operationId: "channel.runtime.restart",
        responses: {
          200: {
            description: "Restarted channel runtime",
            content: {
              "application/json": {
                schema: resolver(ChannelRuntimeSnapshot),
              },
            },
          },
          ...errors(400),
          409: namedErrorResponse(
            "Non-canonical, syntactically invalid, or schema-invalid stored configuration file, or channel runtime failed to reconcile against the committed project configuration",
            ...STORED_CONFIG_CONFLICT_ERROR_NAMES,
            committedConfigReceiptSchema("ProjectConfigCommittedReconcileError"),
          ),
        },
      }),
      validator("query", HttpEmptyQuery),
      validateEmptyOptionalJsonBody,
      async (c) => {
        const disabled = ChannelSupervisor.disabledByProfile()
        if (disabled) return c.json(disabled)
        let config: Config.Info
        try {
          config = await Config.getForProjectRuntime()
        } catch (error) {
          if (error instanceof Config.ProjectConfigCommittedReconcileError) {
            return c.json(Config.committedMutationReceipt(error), 409)
          }
          throw error
        }
        try {
          return c.json(await ChannelSupervisor.restart(config))
        } catch (error) {
          if (ChannelSupervisor.RuntimeStartError.isInstance(error)) {
            const reconcile = new Config.ProjectConfigCommittedReconcileError([error], config)
            return c.json(Config.committedMutationReceipt(reconcile), 409)
          }
          throw error
        }
      },
    ),
)

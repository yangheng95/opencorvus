import z from "zod"
import { ChannelId, ChannelSurface } from "@/channel/catalog"
import { isModelReference } from "@/provider/model-ref"
import { isWellFormedUnicode, LONE_SURROGATE_MESSAGE, wellFormedUnicodeString } from "@/util/unicode-schema"
import { panelMessageStreamEventSchema } from "@opencorvus-ai/transport-protocol"

const STORED_ATTACHMENT_URL = /^\/attachment\/[^/\\?#]+\/[^/\\?#]+$/
const NON_BLANK_PATTERN = /\S/

const nonBlankWellFormedString = (message: string) =>
  z.string().min(1, message).regex(NON_BLANK_PATTERN, message).refine(isWellFormedUnicode, LONE_SURROGATE_MESSAGE)

export const ControlLocalAction = z.discriminatedUnion("type", [
  z
    .object({
      type: z.literal("select_task"),
      taskID: z.string(),
    })
    .strict(),
  z
    .object({
      type: z.literal("select_session"),
      sessionID: z.string(),
    })
    .strict(),
  z
    .object({
      type: z.literal("invalidate_session"),
      sessionID: z.string(),
    })
    .strict(),
])

const ControlAttachment = z.object({
  mime: nonBlankWellFormedString("mime must not be blank"),
  url: nonBlankWellFormedString("url must not be blank"),
  filename: wellFormedUnicodeString().optional(),
})

const ControlStoredAttachment = ControlAttachment.extend({
  url: z
    .string()
    .regex(
      STORED_ATTACHMENT_URL,
      "Control result attachments must reference stored /attachment/<projectID>/<name> resources",
    ),
})

const ControlToolResultRef = z
  .object({
    session_id: z.string(),
    message_id: z.string(),
    part_id: z.string(),
    call_id: z.string(),
    tool_name: z.string(),
  })
  .strict()

export const ControlMessageResult = z
  .object({
    kind: z.enum(["panel_response", "created", "message", "interaction", "progress", "task_list", "cancelled"]),
    message_id: z.string(),
    control_session_id: z.string(),
    tool_result_refs: ControlToolResultRef.array(),
    task_id: z.string().optional(),
    interaction_id: z.string().optional(),
    session_id: z.string().optional(),
    local_action: ControlLocalAction.optional(),
    attachments: ControlStoredAttachment.array().optional(),
  })
  .strict()

export const PanelMessageStreamEvent = panelMessageStreamEventSchema(ControlMessageResult)
export type PanelMessageStreamEvent = z.infer<typeof PanelMessageStreamEvent>

/** Callers validate each attachment with their own transport schema first. */
export function hasAuthoredInput(text: string, attachments?: readonly unknown[]) {
  return text.trim().length > 0 || (attachments?.length ?? 0) > 0
}

/** Shared OpenAPI `anyOf` clause expressing non-blank text or at least one attachment. */
export function authoredInputOpenApiBranches(textField: "text" | "request") {
  return [
    {
      required: [textField],
      properties: {
        [textField]: {
          type: "string",
          pattern: "\\S",
        },
      },
    },
    {
      required: ["attachments"],
      properties: {
        attachments: {
          type: "array",
          minItems: 1,
        },
      },
    },
  ] as const
}

const nonBlankChannelField = (label: string) => nonBlankWellFormedString(`${label} must not be blank`)

const controlCommonFields = {
  text: wellFormedUnicodeString(),
  taskID: nonBlankWellFormedString("taskID must not be blank").optional(),
  sessionID: nonBlankWellFormedString("sessionID must not be blank").optional(),
  model: z
    .string()
    .refine(isModelReference, {
      message: 'Model must be in the format "provider/model".',
    })
    .optional(),
  user_id: wellFormedUnicodeString().optional(),
  request_id: z
    .string()
    .min(1)
    .max(200)
    .regex(NON_BLANK_PATTERN, "request_id must contain non-whitespace characters")
    .refine(isWellFormedUnicode, LONE_SURROGATE_MESSAGE)
    .optional(),
  source: wellFormedUnicodeString().optional(),
  allow_create: z.boolean().default(true),
  attachments: ControlAttachment.array().optional(),
}

const controlFields = z
  .object({
    surface: ChannelSurface,
    ...controlCommonFields,
    channel: wellFormedUnicodeString().optional(),
    thread: wellFormedUnicodeString().optional(),
  })
  .strict()

const localSurfaceFields = z
  .object({
    surface: z.enum(["panel", "gateway"]),
    ...controlCommonFields,
    channel: wellFormedUnicodeString().optional(),
    thread: wellFormedUnicodeString().optional(),
  })
  .strict()

const externalChannelSurfaceFields = z
  .object({
    surface: ChannelId,
    ...controlCommonFields,
    channel: nonBlankChannelField("channel"),
    thread: nonBlankChannelField("thread"),
  })
  .strict()

function toOpenApiObjectBranch(schema: z.ZodType): Record<string, unknown> {
  const { $schema: _schema, ...rest } = z.toJSONSchema(schema, { io: "input", unrepresentable: "any" }) as Record<
    string,
    unknown
  >
  return rest
}

function authoredControl<
  T extends z.ZodType<{
    text: string
    attachments?: readonly unknown[]
    taskID?: string
    sessionID?: string
  }>,
>(schema: T) {
  return schema
    .superRefine((input, ctx) => {
      if (!hasAuthoredInput(input.text, input.attachments)) {
        ctx.addIssue({
          code: "custom",
          path: ["text"],
          message: "Control message requires text or an attachment",
        })
      }
      if (input.taskID && input.sessionID) {
        ctx.addIssue({
          code: "custom",
          path: ["sessionID"],
          message: "Control message cannot specify both taskID and sessionID",
        })
      }
    })
    .meta({
      anyOf: authoredInputOpenApiBranches("text"),
    })
}

const validatedControlMessageInput = controlFields
  .superRefine((input, ctx) => {
    if (!hasAuthoredInput(input.text, input.attachments)) {
      ctx.addIssue({
        code: "custom",
        path: ["text"],
        message: "Control message requires text or an attachment",
      })
    }
    if (input.taskID && input.sessionID) {
      ctx.addIssue({
        code: "custom",
        path: ["sessionID"],
        message: "Control message cannot specify both taskID and sessionID",
      })
    }
    if (ChannelId.safeParse(input.surface).success) {
      if (input.sessionID) {
        ctx.addIssue({
          code: "custom",
          path: ["sessionID"],
          message: `Control channel surface "${input.surface}" cannot target an explicit sessionID`,
        })
      }
      if (!input.channel || !NON_BLANK_PATTERN.test(input.channel)) {
        ctx.addIssue({
          code: "custom",
          path: ["channel"],
          message: `Control channel surface "${input.surface}" requires a non-blank channel`,
        })
      }
      if (!input.thread || !NON_BLANK_PATTERN.test(input.thread)) {
        ctx.addIssue({
          code: "custom",
          path: ["thread"],
          message: `Control channel surface "${input.surface}" requires a non-blank thread`,
        })
      }
    }
  })
  .meta({
    oneOf: [toOpenApiObjectBranch(localSurfaceFields), toOpenApiObjectBranch(externalChannelSurfaceFields)],
    anyOf: authoredInputOpenApiBranches("text"),
  })

// The gateway supplies its own surface. Project the fields before applying
// the cross-field check so the gateway and the panel validate the same body.
export const ControlMessageInput = Object.assign(validatedControlMessageInput, {
  omit(mask: { surface: true }) {
    return authoredControl(controlFields.omit(mask))
  },
})

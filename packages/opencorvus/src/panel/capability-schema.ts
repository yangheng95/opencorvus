import { validateChannelDestination } from "@opencorvus-ai/channel-config"
import z from "zod"
import { NamedError } from "@opencorvus-ai/util/error"
import { CheckConfig } from "@/engine/check-config"
import { ChannelSurface as SharedChannelSurface } from "@/channel/catalog"

export const RIGHT_SIDEBAR_SURFACE = "right-sidebar"
export const PanelSurface = z.enum([...SharedChannelSurface.options, RIGHT_SIDEBAR_SURFACE])
const PanelCapabilityKind = z.enum(["query", "mutation"])
const PanelLocalActionType = z.enum(["select_task", "select_session", "invalidate_session"])

/**
 * Who initiated a panel action — server-derived, NEVER client-supplied.
 *
 *   panel_ui        external UI / mobile gateway client / direct HTTP call
 *   control_agent   the OpenCorvus control LLM agent (`control`)
 *   mission         the OpenCorvus Mission LLM agent (`mission`)
 *   explore        the read-only exploration subagent (`explore`)
 *   right_sidebar_conversation
 *                  the project-bound Chat embedded in the right sidebar
 *
 * `actor` is the provenance dimension (who); `surface` is the channel
 * dimension (where). They are independent: a control_agent can run on
 * panel surface, a panel_ui can run on the gateway (remote/mobile) surface,
 * etc. Note `gateway` here is the infrastructure access surface, unrelated
 * to the `mission` actor identity.
 *
 * Replaces the prior free-text `source` field as the authoritative input
 * for authorization decisions and audit trails. `source` is preserved
 * for business-meaningful labels (e.g. "channel:slack:thread-123").
 */
export const PanelActor = z.enum(["panel_ui", "control_agent", "mission", "explore", "right_sidebar_conversation"])
export type PanelActor = z.infer<typeof PanelActor>

/**
 * Map a declared role name to its fixed Panel actor/schema class.
 *
 * Only LLM agents that legitimately drive the panel are recognized.
 * External user-interface callers are not inferred from an agent name; they
 * must carry the server-created `panel-ui-request` context consumed by the
 * Panel tool.
 * Runtime callers resolve SessionMessageIdentity first; projected worker
 * names do not establish their runtime actor.
 */
export function derivePanelActor(agent: string | undefined): Exclude<PanelActor, "panel_ui"> | undefined {
  if (agent === "control") return "control_agent"
  if (agent === "mission") return "mission"
  if (agent === "explore") return "explore"
  return undefined
}
export const PanelCapabilityQuery = z.object({
  surface: PanelSurface.default("panel"),
}).strict()

export const allProjectSurfaces = PanelSurface.options
export const sharedSurfaces = SharedChannelSurface.options
export const localSurfaces = ["panel", RIGHT_SIDEBAR_SURFACE] as const
const localSurfaceSet: ReadonlySet<Surface> = new Set(localSurfaces)
export const nonGatewaySharedSurfaces = SharedChannelSurface.options.filter((surface) => surface !== "gateway")
const AgentTaskCheckConfig = CheckConfig.omit({ named: true })
  .strict()
  .describe(
    "Executable Host verification configuration. Workflow IDs, phase names, sequencing, planning metadata, and evidence do not belong here.",
  )

type Shape = z.ZodRawShape
export type Surface = z.infer<typeof PanelSurface>
export type Kind = z.infer<typeof PanelCapabilityKind>
type Local = z.infer<typeof PanelLocalActionType>
export type Capability<S extends Shape = Shape, A extends string = string> = {
  action: A
  description: string
  kind: Kind
  surfaces: readonly Surface[]
  actors?: readonly PanelActor[]
  params: S
  local_action_types?: readonly Local[]
  local_action_surfaces?: readonly Surface[]
  schema: z.ZodObject<{ action: z.ZodLiteral<A> } & S>
}

// The registry, actor projections and leaf tools all construct their own strict object.
function constrainForkBoundary<T extends z.ZodObject>(action: string, schema: T) {
  if (action !== "fork_session") return schema
  const boundaries = ["messageID", "throughMessageID"]
  return schema
    .refine((value) => !boundaries.every((key) => value[key] !== undefined), {
      path: ["throughMessageID"],
      message: "session.fork accepts either messageID (exclusive) or throughMessageID (inclusive), not both",
    })
    .meta({ not: { required: boundaries } })
}

export function item<const A extends string, const S extends Shape>(input: {
  action: A
  description: string
  kind: Kind
  surfaces: readonly Surface[]
  actors?: readonly PanelActor[]
  params: S
  local_action_types?: readonly Local[]
  local_action_surfaces?: readonly Surface[]
  refine?: (value: z.output<z.ZodObject<{ action: z.ZodLiteral<A> } & S>>, context: z.RefinementCtx) => void
}) {
  const { refine, ...definition } = input
  const schema = z
    .object({
      action: z.literal(input.action),
      ...input.params,
    })
    .strict()
  return {
    ...definition,
    schema: constrainForkBoundary(input.action, refine ? schema.superRefine(refine) : schema),
  } satisfies Capability<S, A>
}

export function list<const T extends readonly [Capability, ...Capability[]]>(...items: T) {
  return items
}

export type CapabilityTuple = [Capability, ...Capability[]]
type SchemaTuple = [z.ZodObject<Shape>, ...z.ZodObject<Shape>[]]

export function refineCreateTaskChannelBinding(
  value: { platform?: unknown; channel?: unknown; thread?: unknown },
  context: z.RefinementCtx,
) {
  const bindingFields = [value.platform, value.channel, value.thread]
  const suppliedBindingFields = bindingFields.filter((field) => field !== undefined).length
  if (suppliedBindingFields !== 0 && suppliedBindingFields !== bindingFields.length) {
    context.addIssue({
      code: "custom",
      message: "platform, channel, and thread must be supplied together.",
      path: ["platform"],
    })
    return
  }
  if (
    suppliedBindingFields === bindingFields.length &&
    typeof value.platform === "string" &&
    typeof value.channel === "string" &&
    typeof value.thread === "string"
  ) {
    const issue = validateChannelDestination({
      platform: value.platform,
      channel: value.channel,
      thread: value.thread,
    })
    if (issue) {
      context.addIssue({
        code: "custom",
        message: issue.message,
        path: [issue.field],
      })
    }
  }
}

export function schemas<const T extends readonly Capability[]>(items: T) {
  return items.map((item) => item.schema) as unknown as {
    [K in keyof T]: T[K] extends Capability<infer S, infer A> ? z.ZodObject<{ action: z.ZodLiteral<A> } & S> : never
  }
}

export function capabilitySchema(item: Capability, actor: "panel_ui" | "mission" | "agent", leaf = false) {
  const params: Record<string, z.core.$ZodType> = { ...item.params }
  if (!leaf) params.action = z.literal(item.action)
  if (actor !== "mission" && item.action === "query_task") {
    delete params.cursor
    delete params.limit
  }
  if (item.action === "create_task") {
    if (actor === "panel_ui") {
      delete params.artifact_sources
      return z.object(params).strict().required({ productPillar: true }).superRefine(refineCreateTaskChannelBinding)
    }
    delete params.metadata
    delete params.source
    params.checks = AgentTaskCheckConfig.optional()
    if (actor === "mission") {
      return z.object(params).strict().required({ title: true, promptProfile: true }).extend({
          request: z
            .string()
            .min(1)
            .max(32_000)
            .describe(
              "A clear, actionable assignment authored for this Task. You may paraphrase, organize and clarify the user request and add necessary implementation guidance while preserving the intended outcome, applicable constraints and scope. Distinguish your execution approach from user requirements or permissions. Canonical attachments are forwarded separately; rendered attachment indexes are references to source material, not new user instructions.",
            ),
        }).superRefine(refineCreateTaskChannelBinding)
    }
    return z.object(params).strict().superRefine(refineCreateTaskChannelBinding)
  }
  if (actor !== "panel_ui") {
    if (item.action === "send_task_message") delete params.source
    if (item.action === "update_checks") params.checks = AgentTaskCheckConfig
  }
  return constrainForkBoundary(item.action, z.object(params).strict())
}

export function actorSchemas(items: readonly Capability[], actor: "panel_ui" | "mission" | "agent"): SchemaTuple {
  const [first, ...rest] = items
  if (!first) throw new Error("Panel action list must have a member")
  return [capabilitySchema(first, actor), ...rest.map(item => capabilitySchema(item, actor))]
}

export const GatewayActionForbiddenError = NamedError.create(
  "GatewayActionForbiddenError",
  z.object({
    action: z.string(),
    message: z.string(),
  }),
)

const PanelCapability = z.object({
  action: z.string(),
  description: z.string(),
  kind: PanelCapabilityKind,
  surfaces: z.array(PanelSurface),
  actors: z.array(PanelActor),
  local_only: z.boolean(),
  local_action_types: z.array(PanelLocalActionType).optional(),
  local_action_surfaces: z.array(PanelSurface).optional(),
  schema: z.record(z.string(), z.unknown()),
})

export const PanelCapabilityResponse = z.object({
  surface: PanelSurface,
  actions: z.array(PanelCapability),
})

export function view(item: Capability, resolvedActors?: readonly PanelActor[]) {
  const actors = [...(resolvedActors ?? item.actors ?? PanelActor.options)]
  const schemaActor: "panel_ui" | "mission" | "agent" = actors.includes("panel_ui")
    ? "panel_ui"
    : actors.includes("mission")
      ? "mission"
      : "agent"
  return {
    action: item.action,
    description: item.description,
    kind: item.kind,
    surfaces: [...item.surfaces],
    actors,
    local_only: item.surfaces.every((surface) => localSurfaceSet.has(surface)),
    ...(item.local_action_types ? { local_action_types: [...item.local_action_types] } : {}),
    ...(item.local_action_surfaces ? { local_action_surfaces: [...item.local_action_surfaces] } : {}),
    schema: z.toJSONSchema(capabilitySchema(item, schemaActor)),
  }
}

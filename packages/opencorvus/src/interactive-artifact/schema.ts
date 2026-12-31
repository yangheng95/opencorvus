import z from "zod"
import { attachmentNameFromUrl } from "@opencorvus-ai/transport-protocol"
import {
  InteractiveArtifactAttachment,
  InteractiveArtifactFilePreview,
  JsonScalar,
  JsonObject,
  Sha256Digest,
  StableID,
  HexColor,
  IsoDateTime,
  InteractiveArtifactBase,
  InteractiveArtifactDocument,
  InteractiveArtifactTable,
  InteractiveArtifactChart,
  InteractiveArtifactDiagram,
  InteractiveArtifactCode,
  InteractiveArtifactDiff,
  InteractiveArtifactCandlestick,
  InteractiveArtifactMedia,
  InteractiveArtifactMap,
  InteractiveArtifactNotebook,
  InteractiveArtifactPresentation,
  InteractiveArtifactSpreadsheet,
  hasEmbeddedExternalData,
} from "./schema-base"

export { PRESENTATION_NOTES_MAX_CHARACTERS, InteractiveArtifactAttachment, InteractiveArtifactFilePreview } from "./schema-base"

const DashboardMetric = z
  .object({
    id: StableID,
    label: z.string().trim().min(1).max(120),
    value: z.union([z.string().max(120), z.number().finite()]),
    delta: z.number().finite().optional(),
    unit: z.string().trim().min(1).max(40).optional(),
  })
  .strict()

const DashboardFilter = z
  .object({
    id: StableID,
    label: z.string().trim().min(1).max(120),
    field: StableID,
    values: JsonScalar.array().min(1).max(200),
  })
  .strict()

const DashboardView = z
  .object({
    id: StableID,
    title: z.string().trim().min(1).max(160),
    spec: JsonObject.refine((spec) => !hasEmbeddedExternalData(spec), {
      message: "dashboard view spec must not contain external data URLs",
    }),
    span: z.enum(["half", "full"]).default("half"),
  })
  .strict()

const InteractiveArtifactDashboard = InteractiveArtifactBase.extend({
  renderer: z.literal("dashboard@1"),
  metrics: DashboardMetric.array().max(24).default([]),
  filters: DashboardFilter.array().max(12).default([]),
  views: DashboardView.array().min(1).max(24),
  data: z.array(z.record(z.string(), JsonScalar)).min(1).max(50_000),
})
  .strict()
  .refine(
    (payload) =>
      [payload.metrics, payload.filters, payload.views].every(
        (items) => new Set(items.map((item) => item.id)).size === items.length,
      ),
    {
      message: "dashboard metric, filter and view IDs must be unique within their collection",
    },
  )
  .refine(
    (payload) =>
      payload.filters.every(
        (filter) =>
          payload.data.some((row) => filter.field in row) &&
          filter.values.every((value) => payload.data.some((row) => Object.is(row[filter.field], value))),
      ),
    {
      message: "dashboard filters must reference fields and values present in inline data",
      path: ["filters"],
    },
  )

const TimelineItemBase = {
  id: StableID,
  content: z.string().trim().min(1).max(500),
  group: StableID.optional(),
  color: HexColor.optional(),
}

const TimelineItem = z.discriminatedUnion("kind", [
  z.object({ ...TimelineItemBase, kind: z.literal("point"), start: IsoDateTime }).strict(),
  z
    .object({
      ...TimelineItemBase,
      kind: z.literal("range"),
      start: IsoDateTime,
      end: IsoDateTime,
    })
    .strict()
    .refine((item) => Date.parse(item.end) > Date.parse(item.start), {
      message: "timeline range end must be after start",
      path: ["end"],
    }),
  z
    .object({
      ...TimelineItemBase,
      kind: z.literal("background"),
      start: IsoDateTime,
      end: IsoDateTime,
    })
    .strict()
    .refine((item) => Date.parse(item.end) > Date.parse(item.start), {
      message: "timeline background end must be after start",
      path: ["end"],
    }),
])

const TimelineGroup = z
  .object({
    id: StableID,
    label: z.string().trim().min(1).max(160),
  })
  .strict()

export const InteractiveArtifactTimeline = InteractiveArtifactBase.extend({
  renderer: z.literal("timeline@1"),
  groups: TimelineGroup.array().max(200).default([]),
  items: TimelineItem.array().min(1).max(20_000),
  viewport: z
    .object({
      start: IsoDateTime,
      end: IsoDateTime,
    })
    .strict()
    .refine((viewport) => Date.parse(viewport.end) > Date.parse(viewport.start), {
      message: "timeline viewport end must be after start",
      path: ["end"],
    })
    .optional(),
})
  .strict()
  .refine(
    (payload) =>
      new Set(payload.groups.map((group) => group.id)).size === payload.groups.length &&
      new Set(payload.items.map((item) => item.id)).size === payload.items.length,
    {
      message: "timeline group and item IDs must be unique within their collection",
    },
  )
  .refine(
    (payload) => {
      const groupIDs = new Set(payload.groups.map((group) => group.id))
      return payload.items.every((item) => item.group === undefined || groupIDs.has(item.group))
    },
    {
      message: "timeline items must reference an existing group",
      path: ["items"],
    },
  )

const NetworkNode = z
  .object({
    id: StableID,
    label: z.string().trim().min(1).max(160),
    group: z.string().trim().min(1).max(80).optional(),
    metadata: z.record(z.string(), JsonScalar).optional(),
  })
  .strict()

const NetworkEdge = z
  .object({
    id: StableID,
    source: StableID,
    target: StableID,
    label: z.string().trim().min(1).max(160).optional(),
    directed: z.boolean().default(true),
    weight: z.number().finite().positive().optional(),
  })
  .strict()

const InteractiveArtifactNetwork = InteractiveArtifactBase.extend({
  renderer: z.literal("network@1"),
  layout: z.enum(["breadthfirst", "circle", "concentric", "cose", "grid"]).default("cose"),
  nodes: NetworkNode.array().min(1).max(10_000),
  edges: NetworkEdge.array().max(50_000),
})
  .strict()
  .refine(
    (payload) =>
      new Set(payload.nodes.map((node) => node.id)).size === payload.nodes.length &&
      new Set(payload.edges.map((edge) => edge.id)).size === payload.edges.length,
    {
      message: "network node and edge IDs must be unique within their collection",
    },
  )
  .refine(
    (payload) => {
      const nodeIDs = new Set(payload.nodes.map((node) => node.id))
      return payload.edges.every((edge) => nodeIDs.has(edge.source) && nodeIDs.has(edge.target))
    },
    {
      message: "network edges must reference existing nodes",
      path: ["edges"],
    },
  )

const TreeNode = z
  .object({
    id: StableID,
    parentID: StableID.optional(),
    label: z.string().trim().min(1).max(200),
    description: z.string().trim().min(1).max(1_000).optional(),
    metadata: z.record(z.string(), JsonScalar).optional(),
  })
  .strict()

function treeIsAcyclic(nodes: z.infer<typeof TreeNode>[]): boolean {
  const parents = new Map(nodes.map((node) => [node.id, node.parentID]))
  const resolved = new Set<string>()
  for (const node of nodes) {
    if (resolved.has(node.id)) continue
    const visited = new Set<string>()
    let current: string | undefined = node.id
    while (current && !resolved.has(current)) {
      if (visited.has(current)) return false
      visited.add(current)
      current = parents.get(current)
    }
    for (const id of visited) resolved.add(id)
  }
  return true
}

const InteractiveArtifactTree = InteractiveArtifactBase.extend({
  renderer: z.literal("tree@1"),
  nodes: TreeNode.array().min(1).max(10_000),
  defaultExpandedDepth: z.number().int().min(0).max(20).default(1),
})
  .strict()
  .refine((payload) => new Set(payload.nodes.map((node) => node.id)).size === payload.nodes.length, {
    message: "tree node IDs must be globally unique",
    path: ["nodes"],
  })
  .refine(
    (payload) => {
      const ids = new Set(payload.nodes.map((node) => node.id))
      return payload.nodes.every((node) => node.parentID === undefined || ids.has(node.parentID))
    },
    {
      message: "tree nodes must reference an existing parent",
      path: ["nodes"],
    },
  )
  .refine((payload) => treeIsAcyclic(payload.nodes), {
    message: "tree parent references must be acyclic",
    path: ["nodes"],
  })

const InteractiveArtifactTerminal = InteractiveArtifactBase.extend({
  renderer: z.literal("terminal@1"),
  output: z.string().max(2_000_000),
  columns: z.number().int().min(20).max(500).default(100),
  rows: z.number().int().min(5).max(200).default(30),
  command: z.string().trim().min(1).max(2_000).optional(),
  workingDirectory: z.string().trim().min(1).max(2_000).optional(),
  exitCode: z.number().int().min(-255).max(255).optional(),
}).strict()

// Some file pickers supply only an opaque media type. Use the stored resource
// name, never the display label, to choose the validator for those originals.
export function gltfFormat(source: Pick<z.infer<typeof InteractiveArtifactAttachment>, "mime" | "url">) {
  const mime = source.mime.toLowerCase()
  if (mime === "model/gltf-binary") return "binary"
  if (mime === "model/gltf+json") return "json"
  if (mime !== "application/octet-stream") return
  const name = attachmentNameFromUrl(source.url)?.name.toLowerCase()
  if (name?.endsWith(".glb")) return "binary"
  if (name?.endsWith(".gltf")) return "json"
}

const InteractiveArtifactModel3d = InteractiveArtifactBase.extend({
  renderer: z.literal("model-3d@1"),
  source: InteractiveArtifactAttachment,
  alt: z.string().trim().min(1).max(500),
  poster: InteractiveArtifactAttachment.optional(),
  animation: z.string().trim().min(1).max(160).optional(),
  cameraOrbit: z.string().trim().min(1).max(120).optional(),
  exposure: z.number().finite().min(0).max(2).default(1),
})
  .strict()
  .refine(
    (payload) => gltfFormat(payload.source) !== undefined,
    {
      message: "3D model attachment requires model/gltf-binary, model/gltf+json, or an application/octet-stream resource with a .glb or .gltf extension",
      path: ["source", "mime"],
    },
  )
  .refine((payload) => !payload.poster || payload.poster.mime.toLowerCase().startsWith("image/"), {
    message: "3D model poster attachment must be an image",
    path: ["poster", "mime"],
  })

export const McpAppResultFields = z
  .object({
    content: z.array(z.record(z.string(), z.unknown())),
    structuredContent: z.record(z.string(), z.unknown()).optional(),
    isError: z.boolean().optional(),
    _meta: z.record(z.string(), z.unknown()).optional(),
  })

export const McpAppToolLifecycle = z.discriminatedUnion("status", [
  z
    .object({
      status: z.literal("input-streaming"),
      partialInput: z.record(z.string(), z.unknown()),
    })
    .strict(),
  z
    .object({
      status: z.literal("running"),
      input: z.record(z.string(), z.unknown()),
    })
    .strict(),
  z
    .object({
      status: z.literal("completed"),
      input: z.record(z.string(), z.unknown()),
      result: McpAppResultFields.passthrough(),
    })
    .strict(),
  z
    .object({
      status: z.literal("cancelled"),
      input: z.record(z.string(), z.unknown()),
      reason: z.string().trim().min(1).max(2_000).optional(),
    })
    .strict(),
  z
    .object({
      status: z.literal("error"),
      input: z.record(z.string(), z.unknown()),
      message: z.string().trim().min(1).max(2_000),
    })
    .strict(),
])

const McpAppServerAuthority = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("configured") }).strict(),
  z
    .object({
      kind: z.literal("expert-squad"),
      taskID: z.string().trim().min(1),
      expertSquadID: z.string().trim().min(1),
      agentID: z.string().trim().min(1),
      projectionHash: Sha256Digest,
      providerKind: z.enum(["package-mcp-tool", "default-mcp-tool"]),
      toolRef: z.string().trim().min(1),
      providerName: z.string().trim().min(1),
      mcpServerConfigSHA256: Sha256Digest,
    })
    .strict(),
])

const McpAppResourceMetadata = z
  .object({
    csp: z
      .object({
        connectDomains: z.array(z.string().url()).max(100).optional(),
        resourceDomains: z.array(z.string().url()).max(100).optional(),
        frameDomains: z.array(z.string().url()).max(100).optional(),
        baseUriDomains: z.array(z.string().url()).max(100).optional(),
      })
      .strict()
      .optional(),
    permissions: z
      .object({
        camera: z.object({}).strict().optional(),
        microphone: z.object({}).strict().optional(),
        geolocation: z.object({}).strict().optional(),
        clipboardWrite: z.object({}).strict().optional(),
      })
      .strict()
      .optional(),
    domain: z.string().trim().min(1).max(253).optional(),
    prefersBorder: z.boolean().optional(),
  })
  .strict()

const InteractiveArtifactMcpApp = InteractiveArtifactBase.extend({
  renderer: z.literal("mcp-app@1"),
  // MCP means Model Context Protocol. This binding is produced only from one real MCP tool and its ui:// resource.
  server: z
    .object({
      id: z.string().trim().min(1).max(200),
      configDigest: Sha256Digest,
      authority: McpAppServerAuthority,
    })
    .strict(),
  tool: z
    .object({
      name: z.string().trim().min(1).max(200),
      definition: z.record(z.string(), z.unknown()),
      lifecycle: McpAppToolLifecycle,
    })
    .strict(),
  resource: z
    .object({
      uri: z.string().regex(/^ui:\/\/[^/\s?#]+(?:[/?#][^\s]*)?$/),
      mimeType: z.literal("text/html;profile=mcp-app"),
      html: z.string().min(1).max(5_000_000),
      sha: Sha256Digest,
      metadata: McpAppResourceMetadata,
    })
    .strict(),
}).strict()

const PublishableInteractiveArtifactVariants = [
  InteractiveArtifactDocument,
  InteractiveArtifactTable,
  InteractiveArtifactChart,
  InteractiveArtifactDiagram,
  InteractiveArtifactCode,
  InteractiveArtifactDiff,
  InteractiveArtifactCandlestick,
  InteractiveArtifactMedia,
  InteractiveArtifactFilePreview,
  InteractiveArtifactMap,
  InteractiveArtifactNotebook,
  InteractiveArtifactPresentation,
  InteractiveArtifactSpreadsheet,
  InteractiveArtifactDashboard,
  InteractiveArtifactTimeline,
  InteractiveArtifactNetwork,
  InteractiveArtifactTree,
  InteractiveArtifactTerminal,
  InteractiveArtifactModel3d,
] as const

export const PublishableInteractiveArtifactPayload = z
  .discriminatedUnion("renderer", PublishableInteractiveArtifactVariants)
  .meta({ ref: "PublishableInteractiveArtifactPayload" })

export type PublishableInteractiveArtifactPayload = z.infer<typeof PublishableInteractiveArtifactPayload>

const PublishableInteractiveArtifactToolBase = z.object({
  schemaVersion: InteractiveArtifactBase.shape.schemaVersion,
  title: InteractiveArtifactBase.shape.title,
  presentation: InteractiveArtifactBase.shape.presentation,
}).strict()

function interactiveArtifactToolVariant(schema: z.ZodObject<z.ZodRawShape>) {
  const { schemaVersion: _schemaVersion, title: _title, presentation: _presentation, ...shape } = schema.shape
  return z.object(shape).strict()
}

const PublishableInteractiveArtifactToolVariants = PublishableInteractiveArtifactVariants.map((schema) =>
  interactiveArtifactToolVariant(schema as unknown as z.ZodObject<z.ZodRawShape>),
) as unknown as [
  z.ZodObject<z.ZodRawShape>,
  z.ZodObject<z.ZodRawShape>,
  ...z.ZodObject<z.ZodRawShape>[],
]

/**
 * Provider-facing projection of the canonical payload schema. Shared envelope
 * fields appear once instead of being repeated in every renderer branch. The
 * canonical schema remains the only validator for cross-field refinements.
 */
export const PublishableInteractiveArtifactToolPayload = z
  .object({
    schemaVersion: PublishableInteractiveArtifactToolBase.shape.schemaVersion,
    title: PublishableInteractiveArtifactToolBase.shape.title,
    presentation: PublishableInteractiveArtifactToolBase.shape.presentation,
    content: z.discriminatedUnion("renderer", PublishableInteractiveArtifactToolVariants),
  })
  .strict()
  .superRefine((payload, context) => {
    const parsed = PublishableInteractiveArtifactPayload.safeParse({
      schemaVersion: payload.schemaVersion,
      title: payload.title,
      presentation: payload.presentation,
      ...payload.content,
    })
    if (parsed.success) return
    const existing = new Set(
      context.issues.map((issue) => `${(issue.path ?? []).map(String).join("\0")}\0${issue.message}`),
    )
    for (const issue of parsed.error.issues) {
      // Outer field schemas already validate every structural/leaf constraint;
      // only forward novel cross-field custom refinements to avoid duplicate issues.
      if (issue.code !== "custom") continue
      const [head, ...tail] = issue.path
      const mappedPath =
        head === "schemaVersion" || head === "title" || head === "presentation"
          ? issue.path
          : ["content", ...(head !== undefined ? [head] : []), ...tail]
      const key = `${mappedPath.map(String).join("\0")}\0${issue.message}`
      if (existing.has(key)) continue
      existing.add(key)
      context.addIssue({
        code: "custom",
        message: issue.message,
        path: mappedPath,
      })
    }
  })

export type PublishableInteractiveArtifactToolPayload = z.infer<typeof PublishableInteractiveArtifactToolPayload>

export function canonicalPublishableInteractiveArtifactFromToolPayload(
  payload: PublishableInteractiveArtifactToolPayload,
): PublishableInteractiveArtifactPayload {
  return PublishableInteractiveArtifactPayload.parse({
    schemaVersion: payload.schemaVersion,
    title: payload.title,
    presentation: payload.presentation,
    ...payload.content,
  })
}

export const InteractiveArtifactPayload = z
  .discriminatedUnion("renderer", [
    InteractiveArtifactDocument,
    InteractiveArtifactTable,
    InteractiveArtifactChart,
    InteractiveArtifactDiagram,
    InteractiveArtifactCode,
    InteractiveArtifactDiff,
    InteractiveArtifactCandlestick,
    InteractiveArtifactMedia,
    InteractiveArtifactFilePreview,
    InteractiveArtifactMap,
    InteractiveArtifactNotebook,
    InteractiveArtifactPresentation,
    InteractiveArtifactSpreadsheet,
    InteractiveArtifactDashboard,
    InteractiveArtifactTimeline,
    InteractiveArtifactNetwork,
    InteractiveArtifactTree,
    InteractiveArtifactTerminal,
    InteractiveArtifactModel3d,
    InteractiveArtifactMcpApp,
  ])
  .meta({ ref: "InteractiveArtifactPayload" })

export type InteractiveArtifactPayload = z.infer<typeof InteractiveArtifactPayload>

export const InteractiveArtifactRecord = z
  .object({
    id: z.string().min(1),
    sessionID: z.string().min(1),
    messageID: z.string().min(1),
    mcpToolCallID: z.string().min(1).optional(),
    payload: InteractiveArtifactPayload,
    downloads: z
      .array(InteractiveArtifactAttachment.omit({ sha: true, size: true }))
      .max(8)
      .optional(),
    timeCreated: z.number(),
    timeUpdated: z.number(),
  })
  .strict()
  .meta({ ref: "InteractiveArtifactRecord" })

export type InteractiveArtifactRecord = z.infer<typeof InteractiveArtifactRecord>

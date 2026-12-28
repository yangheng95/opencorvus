import z from "zod"
import { RangeSchema } from "./range"
import { VISIBLE_PART_TYPE } from "./part-types"

export const OutputFormatText = z
  .object({
    type: z.literal("text"),
  })
  .meta({
    ref: "OutputFormatText",
  })

export const OutputFormatJsonSchema = z
  .object({
    type: z.literal("json_schema"),
    schema: z.record(z.string(), z.any()).meta({ ref: "JSONSchema" }),
    retryCount: z.number().int().min(0).default(2),
  })
  .meta({
    ref: "OutputFormatJsonSchema",
  })

export const Format = z.discriminatedUnion("type", [OutputFormatText, OutputFormatJsonSchema]).meta({
  ref: "OutputFormat",
})
export type OutputFormat = z.infer<typeof Format>

export const PartBase = z.object({
  id: z.string(),
  sessionID: z.string(),
  messageID: z.string(),
  orderKey: z.string().optional(),
})

export const SnapshotPart = PartBase.extend({
  type: z.literal(VISIBLE_PART_TYPE.snapshot),
  snapshot: z.string(),
}).meta({
  ref: "SnapshotPart",
})
export type SnapshotPart = z.infer<typeof SnapshotPart>

export const PatchPart = PartBase.extend({
  type: z.literal(VISIBLE_PART_TYPE.patch),
  hash: z.string(),
  files: z.string().array(),
  uncheckpointedFiles: z.string().array().optional(),
}).meta({
  ref: "PatchPart",
})
export type PatchPart = z.infer<typeof PatchPart>

export const TextPart = PartBase.extend({
  type: z.literal(VISIBLE_PART_TYPE.text),
  text: z.string(),
  kind: z.enum(["user_content", "control", "context"]).optional(),
  source: z.enum(["user", "system", "task_tool", "mcp_app"]).optional(),
  time: z
    .object({
      start: z.number(),
      end: z.number().optional(),
    })
    .optional(),
  metadata: z.record(z.string(), z.any()).optional(),
})
  .strict()
  .meta({
    ref: "TextPart",
  })
export type TextPart = z.infer<typeof TextPart>

export const ReasoningPart = PartBase.extend({
  type: z.literal(VISIBLE_PART_TYPE.reasoning),
  text: z.string(),
  metadata: z.record(z.string(), z.any()).optional(),
  time: z.object({
    start: z.number(),
    end: z.number().optional(),
  }),
}).meta({
  ref: "ReasoningPart",
})
export type ReasoningPart = z.infer<typeof ReasoningPart>

export const PartErrorIssue = z
  .object({
    path: z.string(),
    message: z.string(),
  })
  .meta({
    ref: "PartErrorIssue",
  })
export type PartErrorIssue = z.infer<typeof PartErrorIssue>

export const PartErrorPart = PartBase.extend({
  type: z.literal(VISIBLE_PART_TYPE.partError),
  title: z.string(),
  message: z.string(),
  issues: z.array(PartErrorIssue),
  originalType: z.string().optional(),
  originalTool: z.string().optional(),
}).meta({
  ref: "PartErrorPart",
})
export type PartErrorPart = z.infer<typeof PartErrorPart>

const SourceProviderFields = {
  provider: z.string().trim().min(1).optional(),
  providerMetadata: z.record(z.string(), z.any()).optional(),
}

const HttpSourceUrl = z.url({ protocol: /^https?$/ })

export const SourceUrlPayload = z
  .object({
    type: z.literal(VISIBLE_PART_TYPE.sourceUrl),
    sourceId: z.string().trim().min(1),
    url: HttpSourceUrl,
    title: z.string().trim().min(1).optional(),
    snippet: z.string().trim().min(1).optional(),
    author: z.string().trim().min(1).optional(),
    publishedAt: z.string().trim().min(1).optional(),
    ...SourceProviderFields,
  })
  .strict()
  .meta({ ref: "SourceUrlPayload" })
export type SourceUrlPayload = z.infer<typeof SourceUrlPayload>

export const SourceDocumentPayload = z
  .object({
    type: z.literal(VISIBLE_PART_TYPE.sourceDocument),
    sourceId: z.string().trim().min(1),
    mediaType: z.string().trim().min(1),
    title: z.string().trim().min(1),
    filename: z.string().trim().min(1).optional(),
    ...SourceProviderFields,
  })
  .strict()
  .meta({ ref: "SourceDocumentPayload" })
export type SourceDocumentPayload = z.infer<typeof SourceDocumentPayload>

export const SourceFileRange = z
  .object({
    startLine: z.number().int().positive(),
    endLine: z.number().int().positive(),
    startColumn: z.number().int().positive().describe("1-based UTF-16 column within a single-line source").optional(),
  })
  .refine((value) => value.endLine >= value.startLine, {
    message: "source file range endLine must be greater than or equal to startLine",
    path: ["endLine"],
  })
  .refine((value) => value.startColumn === undefined || value.startLine === value.endLine, {
    message: "source file range startColumn requires a single-line range",
    path: ["startColumn"],
  })
  .meta({ ref: "SourceFileRange" })

export const SourceFilePayload = z
  .object({
    type: z.literal(VISIBLE_PART_TYPE.sourceFile),
    sourceId: z.string().trim().min(1),
    path: z.string().min(1),
    title: z.string().min(1),
    snippet: z.string().optional(),
    origin: z.literal("attachment").optional(),
    range: SourceFileRange.optional(),
    symbol: z.string().trim().min(1).optional(),
    ...SourceProviderFields,
  })
  .strict()
  .meta({ ref: "SourceFilePayload" })
export type SourceFilePayload = z.infer<typeof SourceFilePayload>

export const SourcePayload = z
  .discriminatedUnion("type", [SourceUrlPayload, SourceDocumentPayload, SourceFilePayload])
  .meta({ ref: "SourcePayload" })
export type SourcePayload = z.infer<typeof SourcePayload>

const ToolResultPartBinding = { toolPartID: PartBase.shape.id.optional() }

export const SourceUrlPart = PartBase.extend({ ...SourceUrlPayload.shape, ...ToolResultPartBinding }).meta({ ref: "SourceUrlPart" })
export type SourceUrlPart = z.infer<typeof SourceUrlPart>

export const SourceDocumentPart = PartBase.extend({ ...SourceDocumentPayload.shape, ...ToolResultPartBinding }).meta({ ref: "SourceDocumentPart" })
export type SourceDocumentPart = z.infer<typeof SourceDocumentPart>

export const SourceFilePart = PartBase.extend({ ...SourceFilePayload.shape, ...ToolResultPartBinding }).meta({ ref: "SourceFilePart" })
export type SourceFilePart = z.infer<typeof SourceFilePart>

export const SourcePart = z
  .discriminatedUnion("type", [SourceUrlPart, SourceDocumentPart, SourceFilePart])
  .meta({ ref: "SourcePart" })
export type SourcePart = z.infer<typeof SourcePart>

const FilePartSourceBase = z.object({
  text: z
    .object({
      value: z.string(),
      start: z.number().int(),
      end: z.number().int(),
    })
    .meta({
      ref: "FilePartSourceText",
    }),
})

export const FileSource = FilePartSourceBase.extend({
  type: z.literal("file"),
  path: z.string(),
}).meta({
  ref: "FileSource",
})

export const SymbolSource = FilePartSourceBase.extend({
  type: z.literal("symbol"),
  path: z.string(),
  range: RangeSchema,
  name: z.string(),
  kind: z.number().int(),
}).meta({
  ref: "SymbolSource",
})

export const ResourceSource = FilePartSourceBase.extend({
  type: z.literal("resource"),
  clientName: z.string(),
  uri: z.string(),
}).meta({
  ref: "ResourceSource",
})

export const FilePartSource = z.discriminatedUnion("type", [FileSource, SymbolSource, ResourceSource]).meta({
  ref: "FilePartSource",
})

export const FilePart = PartBase.extend({
  type: z.literal(VISIBLE_PART_TYPE.file),
  mime: z.string(),
  filename: z.string().optional(),
  url: z.string(),
  /** Manual uploads and links emitted in tool output can carry a locator instead of provider-bound bytes. */
  presentation: z.literal("attachment-index").optional(),
  source: FilePartSource.optional(),
}).meta({
  ref: "FilePart",
})
export type FilePart = z.infer<typeof FilePart>

export const InteractiveArtifactPart = PartBase.extend({
  type: z.literal(VISIBLE_PART_TYPE.interactiveArtifact),
  artifactID: z.string().trim().min(1),
  ...ToolResultPartBinding,
})
  .strict()
  .meta({
    ref: "InteractiveArtifactPart",
  })
export type InteractiveArtifactPart = z.infer<typeof InteractiveArtifactPart>

import z from "zod"
import { SkillNameSchema } from "./name"
import { SkillPlatform } from "./platform"
import { SkillRequiredTools } from "./required-tools"

const expirationFormat = z.union([z.iso.date(), z.iso.datetime({ offset: true })])

export function parseStrictExpirationTimestamp(value: string): number {
  const timestamp = value.trim().toUpperCase()
  return expirationFormat.safeParse(timestamp).success ? Date.parse(timestamp) : Number.NaN
}

const ExpirationTimestamp = z
  .preprocess(
    (value) => {
      if (value instanceof Date) return Number.isNaN(value.getTime()) ? value : value.toISOString()
      if (typeof value === "number" && Number.isFinite(value)) {
        const date = new Date(value)
        return Number.isNaN(date.getTime()) ? value : date.toISOString()
      }
      if (typeof value === "string") return value.trim()
      return value
    },
    z
      .string()
      .refine((value) => !Number.isNaN(parseStrictExpirationTimestamp(value)), "expires_at must be a valid timestamp"),
  )
  .optional()

const DescriptiveMetadata = z.record(z.string(), z.string())

function projectDescriptiveMetadata(input: unknown) {
  if (!input || typeof input !== "object" || Array.isArray(input)) return input
  const definition = input as Record<string, unknown>
  const metadata = definition.metadata
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) return input
  const entries = Object.entries(metadata).filter((entry): entry is [string, string] => typeof entry[1] === "string")
  const { metadata: _, ...rest } = definition
  return entries.length ? { ...rest, metadata: Object.fromEntries(entries) } : rest
}

export const DefinitionFields = z.object({
  name: SkillNameSchema,
  description: z.string(),
  aliases: z.array(z.string().trim().min(1)).optional().default([]),
  license: z.string().optional(),
  compatibility: z.string().min(1).max(500).optional(),
  metadata: DescriptiveMetadata.optional(),
  platforms: z.array(SkillPlatform.Schema).optional().default([]),
  /** Auto-detect conditions — skill is loaded when any condition matches the project
   *  OR the active task. File / deps scan the Instance directory; task_signals are
   *  derived from the current task's request, attachments, and scripts. Any single
   *  matching condition (across all three buckets) is sufficient. */
  auto_detect: z
    .object({
      files: z.array(z.string()).optional(),
      deps: z.array(z.string()).optional(),
      task_signals: z
        .object({
          has_attachment_image: z
            .boolean()
            .optional()
            .describe("True when the task carries a reference image attachment."),
          request_contains_url: z
            .boolean()
            .optional()
            .describe("True when the task request text contains an HTTP(S) URL, independent of provider."),
          package_has_script: z
            .array(z.string())
            .optional()
            .describe("Any of the listed npm/bun scripts exists in the project's package.json."),
          request_text_any: z
            .array(z.string())
            .optional()
            .describe("Any listed case-insensitive substring must appear in the task request text."),
        })
        .optional(),
    })
    .optional(),
  /** Priority for ordering when multiple skills match (higher = first). */
  priority: z.number().optional().default(0),
  required_tools: SkillRequiredTools.describe(
    "Skill eligibility requires every listed tool to be available to the executing role. An empty list imposes no tool requirements.",
  ),
  expires_at: ExpirationTimestamp,
})
export const Definition = z.preprocess(projectDescriptiveMetadata, DefinitionFields)
export type Definition = z.infer<typeof Definition>

export const PackageDefinition = z.preprocess(
  projectDescriptiveMetadata,
  DefinitionFields.extend({
    description: z.string().trim().min(1),
  }).strip(),
)
export type PackageDefinition = z.infer<typeof PackageDefinition>

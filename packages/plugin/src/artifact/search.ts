import { z } from "zod"
import {
  ArtifactCatalogValueSchema,
  ArtifactReadLocatorSchema,
  EngineArtifactTypeSchema,
  ArtifactFilterValuesSchema,
  ArtifactExactLabelSchema,
  ArtifactLocatorReferenceSchema,
} from "./locator.js"
import {
  ArtifactSchemaLimits,
  ArtifactIdentifierSchema,
  ArtifactProducerSchema,
  ArtifactSHA256Schema,
} from "../artifact-producer.js"
import { TaskArtifactMediaTypeSchema } from "../task-artifact.js"

export const ArtifactCatalogSourceSchema = z.enum(["engine_artifact", "task_artifact"])
export const ArtifactVersionScopeSchema = z.enum(["current", "historical", "all"])
export const ArtifactSearchSortSchema = z.enum(["relevance", "newest", "oldest", "name"])
export const ArtifactSearchMatchModeSchema = z.enum([
  "exact_identity",
  "exact_label",
  "exact_metadata_value",
  "label_prefix",
  "label_substring",
  "metadata_substring",
  "fuzzy_label",
  "fuzzy_metadata",
])

export const ArtifactSearchMatchSchema = z
  .object({
    tier: ArtifactSearchMatchModeSchema,
    score: z.number().finite().min(0).max(1).optional(),
    matched_fields: z.array(ArtifactCatalogValueSchema).min(1).max(ArtifactSchemaLimits.filterValues),
  })
  .strict()

export const ArtifactCatalogVersionSchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("current"), catalog_revision: z.number().int().positive() }).strict(),
  z.object({ state: z.literal("historical"), catalog_revision: z.number().int().positive() }).strict(),
  z.object({ state: z.literal("immutable"), publication_sequence: z.number().int().positive() }).strict(),
])

export const ArtifactCatalogEntrySchema = z
  .object({
    source: ArtifactCatalogSourceSchema,
    locator: ArtifactReadLocatorSchema,
    kind: ArtifactCatalogValueSchema,
    artifact_type: EngineArtifactTypeSchema.optional(),
    schema_diagnostic: z.string().min(1).max(ArtifactSchemaLimits.schemaDiagnosticLength).optional(),
    schema_diagnostic_truncated: z.boolean(),
    label: z.string().max(ArtifactSchemaLimits.labelLength),
    label_truncated: z.boolean(),
    goal_id: ArtifactIdentifierSchema.nullable(),
    import_source_task_id: ArtifactIdentifierSchema.nullable(),
    producer: ArtifactProducerSchema.nullable(),
    created_at_ms: z.number().int().nonnegative(),
    updated_at_ms: z.number().int().nonnegative().optional(),
    bytes: z.number().int().nonnegative(),
    sha256: ArtifactSHA256Schema,
    resource_count: z.number().int().nonnegative(),
    resource_media_types: z.array(TaskArtifactMediaTypeSchema).max(ArtifactSchemaLimits.resourceMediaTypes),
    resource_media_types_truncated: z.boolean(),
    version: ArtifactCatalogVersionSchema,
    match: ArtifactSearchMatchSchema.optional(),
  })
  .strict()
  .superRefine((entry, context) => {
    const engineVersion = entry.version.state === "current" || entry.version.state === "historical"
    if (engineVersion !== (entry.source === "engine_artifact")) {
      context.addIssue({
        code: "custom",
        path: ["version"],
        message: "Engine entries must be current/historical and Task Artifact entries must be immutable",
      })
    }
    if ((entry.source === "engine_artifact") !== (entry.locator.source === "engine_artifact")) {
      context.addIssue({
        code: "custom",
        path: ["locator", "source"],
        message: "Catalog entry source must match its exact locator authority",
      })
    }
    if (
      entry.source === "engine_artifact" &&
      entry.locator.source === "engine_artifact" &&
      (entry.version.state === "current" || entry.version.state === "historical") &&
      entry.locator.catalog_revision !== entry.version.catalog_revision
    ) {
      context.addIssue({
        code: "custom",
        path: ["locator", "catalog_revision"],
        message: "Engine locator catalog_revision must equal the entry version revision",
      })
    }
  })

const ArtifactSearchInputObjectSchema = z
  .object({
    query: z
      .object({
        text: z.string().trim().min(1).max(ArtifactSchemaLimits.queryLength),
        mode: z.enum(["substring", "fuzzy"]).default("substring"),
      })
      .strict()
      .optional()
      .describe(
        "Optional hierarchical candidate query over bounded catalog identity, label, type, producer, Goal, and resource metadata. Fuzzy mode is explicit and never selects evidence. Omit query to enumerate.",
      ),
    labels: ArtifactFilterValuesSchema(ArtifactExactLabelSchema)
      .optional()
      .describe("Optional exact stable Artifact-label filter."),
    sources: z
      .array(ArtifactCatalogSourceSchema)
      .min(1)
      .max(ArtifactCatalogSourceSchema.options.length)
      .optional()
      .describe("Optional authoritative-store filter. Omit it to include every catalog provider."),
    kinds: ArtifactFilterValuesSchema(ArtifactCatalogValueSchema)
      .optional()
      .describe("Optional exact persisted Artifact-kind filter."),
    artifact_types: ArtifactFilterValuesSchema(EngineArtifactTypeSchema)
      .optional()
      .describe("Optional exact namespaced Artifact-type filter."),
    import_source_task_ids: ArtifactFilterValuesSchema(ArtifactIdentifierSchema)
      .optional()
      .describe(
        "Optional exact source-Task lineage filter for imported Engine Artifacts. Non-imported entries never match.",
      ),
    media_types: ArtifactFilterValuesSchema(TaskArtifactMediaTypeSchema)
      .optional()
      .describe("Optional exact resource media-type filter."),
    producer_agent_ids: ArtifactFilterValuesSchema(ArtifactIdentifierSchema)
      .optional()
      .describe(
        "Optional exact projected producer Agent-identity filter. Core-owned typed projections never match this filter; select those by label, kind, artifact type, or Goal.",
      ),
    producer_squad_ids: ArtifactFilterValuesSchema(ArtifactIdentifierSchema)
      .optional()
      .describe(
        "Optional exact projected producer Expert Squad identity filter. Core-owned typed projections never match this filter.",
      ),
    producer_session_ids: ArtifactFilterValuesSchema(ArtifactIdentifierSchema)
      .optional()
      .describe(
        "Optional exact projected or Mission producer Session identity filter. Core-owned typed projections never match this filter.",
      ),
    goal_ids: ArtifactFilterValuesSchema(ArtifactIdentifierSchema)
      .optional()
      .describe("Optional exact logical Goal-subject filter."),
    created_at_or_after_ms: z
      .number()
      .int()
      .nonnegative()
      .optional()
      .describe("Optional inclusive lower creation-time bound in Unix milliseconds."),
    created_before_ms: z
      .number()
      .int()
      .positive()
      .optional()
      .describe("Optional exclusive upper creation-time bound in Unix milliseconds."),
    version_scope: ArtifactVersionScopeSchema.default("current").describe(
      "Engine version scope at the frozen catalog revision. Task Artifact snapshots are immutable.",
    ),
    sort: ArtifactSearchSortSchema.optional().describe(
      "Explicit candidate order. Defaults to relevance when query is present and newest otherwise.",
    ),
    limit: z
      .number()
      .int()
      .min(1)
      .max(ArtifactSchemaLimits.maxSearchLimit)
      .default(ArtifactSchemaLimits.defaultSearchLimit)
      .describe("Maximum entries in this stable catalog page."),
    cursor: z
      .string()
      .min(1)
      .max(ArtifactSchemaLimits.cursorLength)
      .optional()
      .describe("Opaque cursor returned by the preceding page; omit it for the first page."),
  })
  .strict()

export function refineArtifactSearchInput(
  input: Pick<z.infer<typeof ArtifactSearchInputObjectSchema>, "query" | "sort">,
  context: z.RefinementCtx,
) {
  if (input.sort === "relevance" && !input.query) {
    context.addIssue({
      code: "custom",
      path: ["sort"],
      message: "relevance sort requires query",
    })
  }
}

export const ArtifactSearchInputSchema = ArtifactSearchInputObjectSchema.superRefine(refineArtifactSearchInput)

export const ArtifactSearchBatchInputSchema = z
  .object({
    queries: z
      .array(ArtifactSearchInputSchema)
      .min(1)
      .max(ArtifactSchemaLimits.batchItems)
      .describe(
        "Independent searches in one call. Combine exact filter values in each query; apply each next_queries patch to queries[request_index] and resubmit pending_queries indexes unchanged.",
      ),
  })
  .strict()

export const ArtifactSearchAppliedFiltersSchema = ArtifactSearchInputObjectSchema.omit({
  cursor: true,
}).superRefine(refineArtifactSearchInput)

export const ArtifactSearchWithoutLimitSchema = ArtifactSearchInputObjectSchema.omit({
  limit: true,
}).superRefine(refineArtifactSearchInput)

export const ArtifactCatalogFacetsSchema = z
  .object({
    sources: z.array(ArtifactCatalogSourceSchema).max(ArtifactCatalogSourceSchema.options.length),
    kinds: z.array(ArtifactCatalogValueSchema).max(ArtifactSchemaLimits.facetValues),
    artifact_types: z.array(EngineArtifactTypeSchema).max(ArtifactSchemaLimits.facetValues),
    producer_agent_ids: z.array(ArtifactIdentifierSchema).max(ArtifactSchemaLimits.facetValues),
    producer_squad_ids: z.array(ArtifactIdentifierSchema).max(ArtifactSchemaLimits.facetValues),
    producer_session_ids: z.array(ArtifactIdentifierSchema).max(ArtifactSchemaLimits.facetValues),
    goal_ids: z.array(ArtifactIdentifierSchema).max(ArtifactSchemaLimits.facetValues),
    import_source_task_ids: z.array(ArtifactIdentifierSchema).max(ArtifactSchemaLimits.facetValues),
    media_types: z.array(TaskArtifactMediaTypeSchema).max(ArtifactSchemaLimits.facetValues),
    created_at_min_ms: z.number().int().nonnegative().nullable(),
    created_at_max_ms: z.number().int().nonnegative().nullable(),
    truncated: z.boolean(),
  })
  .strict()

export const ArtifactCatalogProviderErrorSchema = z
  .object({
    source: ArtifactCatalogSourceSchema,
    message: z.string().min(1).max(ArtifactSchemaLimits.providerErrorLength),
  })
  .strict()

export const ArtifactSearchResolutionSchema = z
  .object({
    scope: z
      .object({
        sources: z.array(ArtifactCatalogSourceSchema).min(1).max(ArtifactCatalogSourceSchema.options.length),
        version_scope: ArtifactVersionScopeSchema,
      })
      .strict()
      .describe(
        "Requested current-Task catalog scope shared by counts, completeness and resolution; excluded sources are unobserved.",
      ),
    status: z.enum(["no_match", "unique_candidate", "ambiguous_candidates", "incomplete_catalog"]),
    candidate_count: z.number().int().nonnegative(),
    unmatched_filters: z
      .object({
        sources: z.array(ArtifactCatalogSourceSchema),
        kinds: z.array(ArtifactCatalogValueSchema),
        artifact_types: z.array(EngineArtifactTypeSchema),
        labels: z.array(ArtifactExactLabelSchema),
        producer_agent_ids: z.array(ArtifactIdentifierSchema),
        producer_squad_ids: z.array(ArtifactIdentifierSchema),
        producer_session_ids: z.array(ArtifactIdentifierSchema),
        goal_ids: z.array(ArtifactIdentifierSchema),
        import_source_task_ids: z.array(ArtifactIdentifierSchema),
        media_types: z.array(TaskArtifactMediaTypeSchema),
      })
      .strict(),
    filter_intersection_empty: z.boolean(),
    limitations: z.array(z.enum(["provider_error", "metadata_truncated"])),
  })
  .strict()

export const ArtifactSearchPageSchema = z
  .object({
    entries: z.array(ArtifactCatalogEntrySchema).max(ArtifactSchemaLimits.catalogEntries),
    next_cursor: z.string().min(1).max(ArtifactSchemaLimits.cursorLength).nullable(),
    catalog_total: z.number().int().nonnegative(),
    filtered_total: z.number().int().nonnegative(),
    catalog_complete: z.boolean(),
    metadata_truncated: z.boolean(),
    provider_errors: z.array(ArtifactCatalogProviderErrorSchema).max(ArtifactSchemaLimits.providerErrors),
    applied_filters: ArtifactSearchAppliedFiltersSchema,
    facets: ArtifactCatalogFacetsSchema,
    resolution: ArtifactSearchResolutionSchema,
  })
  .strict()

/**
 * The complete catalog page projected into an Agent tool result.
 *
 * Facets and applied filters are search diagnostics, not page membership.
 * The compact resolution scope remains visible so completeness and no-match
 * facts cannot be mistaken for observations of excluded catalog sources.
 * Omitting them keeps the exact entries, stable cursor, provider health, and
 * metadata-completeness facts within a bounded model transport. Callers
 * already own the filters they supplied and can issue a separate search when
 * they need different discovery metadata.
 */
export const ArtifactSearchTransportPageSchema = ArtifactSearchPageSchema.omit({
  applied_filters: true,
  facets: true,
})

export const ArtifactSearchReferenceTransportPageSchema = ArtifactSearchTransportPageSchema.extend({
  entries: z
    .array(
      ArtifactCatalogEntrySchema.extend({
        artifact_locator_ref: ArtifactLocatorReferenceSchema,
      }),
    )
    .max(ArtifactSchemaLimits.catalogEntries),
})
export type ArtifactCatalogEntry = z.infer<typeof ArtifactCatalogEntrySchema>
export type ArtifactSearchInput = z.infer<typeof ArtifactSearchInputSchema>
export type ArtifactSearchRequest = z.input<typeof ArtifactSearchInputSchema>
export type ArtifactSearchPage = z.infer<typeof ArtifactSearchPageSchema>

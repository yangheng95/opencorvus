/**
 * Frontend Design Agent schema and output types.
 *
 * Zod schemas live in this module, while
 * output-tools.ts owns collection, normalization, and report rendering.
 */
import { z } from "zod"
import { VisualRegionBindingManifestSchema } from "./visual-region-binding-schema"
import {
  SourceReferenceStringSchema,
  FrontendProjectEntrypointStringSchema,
  RenderedSkeletonPreviewArtifactSchema,
  EvidenceViewport,
  FlexibleStringListSchema,
  ComponentReusePlanItemSchema,
  BaselineReplacementPlanItemSchema,
  CompactTemplateItemSchema,
  MaterialInventoryItemSchema,
  DesignDirectionSchema,
  AntiSlopReviewItemSchema,
  ImplementationPhaseOutcomeSchema,
  VisualValidationEvidenceBaseSchema,
  GreenfieldVisualValidationEvidenceSchema,
  ReferenceVisualValidationEvidenceSchema,
  VisualValidationEvidenceSchema,
  VisualValidationEvidenceListDescription,
  CompetitorReferenceEvidenceSchema,
} from "./design-evidence"
export {
  FrontendDesignModeSchema,
  type FrontendDesignMode,
  RenderedSkeletonPreviewArtifactSchema,
  VisualValidationDiffArtifactSchema,
  FrontendComparisonManifest,
  VisualSpecSchema,
  ComponentReusePlanItemSchema,
  BaselineReplacementPlanItemSchema,
  MaterialInventoryItemSchema,
  DesignDirectionSchema,
  AntiSlopReviewItemSchema,
  ImplementationPhase,
  ImplementationPhaseOutcomeSchema,
  type VisualValidationEvidence,
  CompetitorReferenceEvidenceSchema,
} from "./design-evidence"

const OptionalMarkdownField = (description: string) =>
  z
    .string()
    .default("")
    .describe(
      `${description} Prefer concise markdown. For dense pages, omit this field and use the matching structured *_items field so the tool can render markdown safely.`,
    )

// Snapshot schema derived from the current incremental frontend fact collector.
export const FrontendDesignPayloadSchema = z
  .object({
    design_system: z
      .string()
      .min(1)
      .describe("Detected design system — e.g. 'Material 3', 'custom dark with teal accents'."),
    tech_stack: z
      .array(z.string().min(1))
      .min(1)
      .describe(
        "Recommended implementation stack hints for this frontend, including framework, styling, mock-data/API, " +
          "mock-data, and runtime choices when the observed requirements call for them. Prefer the existing repository " +
          "stack and declared data contracts unless inspected evidence establishes additional runtime needs. " +
          "Do not name implementation infrastructure or services unless they are explicitly declared by task evidence.",
      ),
    final_acceptance_mode: z
      .enum(["visual_baseline_allowed", "maintainable_replacement_required"])
      .describe(
        "Explicit acceptance mode. Use visual_baseline_allowed with frontend_project.role=visual_baseline_input only when the visual surface has rendered screenshot review evidence. Use maintainable_replacement_required when the declared task requires a production-mergeable implementation, target design-system/component reuse, accessibility/component semantics, or replacement of generated output in the same task.",
      ),
    frontend_template: OptionalMarkdownField(
      "Authoritative frontend template for the frontend_design-delivered visual surface: static route/file, layout slots, source entrypoints, visible regions, states, explicitly scoped viewport evidence, and acceptance anchors.",
    ),
    frontend_template_sections: z
      .array(CompactTemplateItemSchema)
      .default([])
      .describe(
        "Preferred compact replacement for a long frontend_template string. Use one item per route, layout slot, scoped viewport evidence item, or acceptance anchor.",
      ),
    design_directions: z
      .array(DesignDirectionSchema)
      .default([])
      .describe(
        "Competing named design directions considered before the selected handoff when the declared task calls for alternatives.",
      ),
    selected_design_direction_id: z
      .string()
      .default("")
      .describe("The id from design_directions selected for downstream implementation, empty when no alternatives were needed."),
    anti_slop_review: z
      .array(AntiSlopReviewItemSchema)
      .default([])
      .describe(
        "Rejected shallow or generic design traits and the evidence-backed corrections applied before handoff.",
      ),
    competitor_reference_evidence: z
      .array(CompetitorReferenceEvidenceSchema)
      .default([])
      .describe(
        "Competitor or design-reference evidence inspected when declared by the task. Each item must come from user, frontend_research, deep_research, or task material evidence; frontend_design must not invent URLs.",
      ),
    fillable_modules: OptionalMarkdownField(
      "Modules/slots frontend_design filled or left as explicit source debt: page modules, data modules, interactions, state, adapters, and verification modules.",
    ),
    fillable_module_items: z
      .array(CompactTemplateItemSchema)
      .default([])
      .describe("Preferred compact replacement for a long fillable_modules string. Use one item per module or slot."),
    component_inventory: OptionalMarkdownField(
      "Concise component-family cross-check. Do not use this as a standalone checklist; direct downstream agents to component_reuse_plan, quality_project_contract, completeness_review, open_questions, and named source artifacts. If omitted, it is rendered as a compact reuse-family summary from component_reuse_plan.",
    ),
    component_reuse_plan: z
      .array(ComponentReusePlanItemSchema)
      .min(1)
      .describe(
        "Structured, auditable reuse plan for the implementation surface. Each reusable family must say whether frontend_design reused an existing project component/design-system primitive, used a mature maintained library, kept the extracted DOM/CSS baseline until replacement is safe, or used a justified project-specific component. This keeps complex controls tied to project/library ownership without turning the handoff into a component catalog.",
      ),
    baseline_replacement_plan: z
      .array(BaselineReplacementPlanItemSchema)
      .default([])
      .describe(
        "Optional source-region evolution plan. Use it only when a specific raw/generated skeleton region should be replaced, deleted, or deferred during in-place refinement. It is diagnostic/planning evidence, not a schema requirement and not a requirement to delete the whole skeleton.",
      ),
    quality_project_contract: OptionalMarkdownField(
      "The skeleton-to-project transcription contract for the later workflow. It explains how the screenshot-validated visual HTML skeleton plus source IR/content/style/token evidence becomes maintainable project source with semantic components, data modules, styling, asset ownership, runtime entrypoints, and verification evidence; if screenshot validation is missing, it must name the blocker instead. The current skeleton is not the implementation target or acceptance app root.",
    ),
    quality_project_items: z
      .array(CompactTemplateItemSchema)
      .default([])
      .describe(
        "Preferred compact replacement for a long quality_project_contract string. Use one item per source module, component group, data module, style module, asset strategy, or verification requirement.",
      ),
    implementation_phase_outcomes: z
      .array(ImplementationPhaseOutcomeSchema)
      .default([])
      .describe(
        "Structured phase outcomes for maintainable replacement. Required when final_acceptance_mode=maintainable_replacement_required and must cover evidence_lock, implementation_scaffold, data_component_transcription, runtime_visual_verification, and source_quality_cleanup. Projected planning consumers use this before component_inventory/component_reuse_plan.",
      ),
    material_inventory: OptionalMarkdownField(
      "Material and asset inventory: CSS/tokens, sidecar SVG/image/canvas assets, data fixtures, text samples, icons, fonts, and dense resources.",
    ),
    material_inventory_items: z
      .array(MaterialInventoryItemSchema)
      .min(1)
      .describe(
        "Required compact material inventory. Include at least one item covering the CSS/tokens, sidecar SVG/image/canvas assets, data fixtures, text samples, icons, fonts, or dense resources needed to reproduce the frontend. Reference paths/ids instead of dense payloads.",
      ),
    frontend_project: z
      .object({
        status: z.enum(["created", "not_created", "blocked"]).default("not_created"),
        role: z
          .enum(["source_baseline_input", "implementation_target", "visual_baseline_input", "blocked"])
          .default("source_baseline_input"),
        project_root: z.string().default(""),
        source_package: z.string().default(""),
        entrypoints: z
          .array(FrontendProjectEntrypointStringSchema)
          .default([])
          .describe(
            "Role-specific entrypoint paths. For role=implementation_target, every item must be a real project-root-relative file under project_root. For role=visual_baseline_input, name source-editable visual-html-skeleton entry files such as index.html and token/region CSS. Rendered screenshots, preview captures, and diff outputs belong in visual_validation_evidence, not entrypoints. Do not put .opencorvus report paths or prose here.",
          ),
        generation_tool: z.string().default(""),
        notes: z.array(z.string().min(1)).default([]),
      })
      .strict()
      .default({
        status: "not_created",
        role: "source_baseline_input",
        project_root: "",
        source_package: "",
        entrypoints: [],
        generation_tool: "",
        notes: [],
      })
      .describe(
        "Concrete frontend-design project output. Identify the declared output role, project root, source-editable entrypoints, explicit source/evidence identity when applicable, generation tool, completed work, unfinished visual debt, and materialization defects.",
      ),
    visual_consistency_contract: OptionalMarkdownField(
      "Binding visual-fidelity frontend template section: declared viewport inventory, pixel hierarchy, colors, typography, spacing, states, explicitly scoped layout rules, comparison criteria, and evidence artifacts.",
    ),
    visual_consistency_items: z
      .array(CompactTemplateItemSchema)
      .default([])
      .describe(
        "Preferred compact replacement for a long visual_consistency_contract string. Use one item per scoped viewport, region, or visual rule.",
      ),
    visual_validation_evidence: z
      .array(VisualValidationEvidenceSchema)
      .default([])
      .describe(VisualValidationEvidenceListDescription),
    visual_region_bindings: z
      .array(VisualRegionBindingManifestSchema)
      .default([])
      .describe(
        "Structured VisualRegionBinding crop manifests completed by frontend_design for projected planning consumers that own reference_coverage.reference_regions.",
      ),
    ui_data_contract: OptionalMarkdownField(
      "UI data contract required to reproduce the frontend: local mock/static data, observable endpoints when present, state transitions, and error/loading behavior.",
    ),
    ui_data_contract_items: z
      .array(CompactTemplateItemSchema)
      .default([])
      .describe(
        "Preferred compact replacement for a long ui_data_contract string. Use one item per entity, fixture, endpoint, or state model.",
      ),
    template_iteration_notes: z
      .array(z.string().min(1))
      .min(1)
      .describe(
        "One or more genuine frontend template review findings completed before handoff. Each item must name what was checked, what was missing or corrected, and why the resulting frontend template is now safe for downstream agents.",
      ),
    completeness_review: z
      .string()
      .min(1)
      .describe(
        "Completeness audit and primary human-readable problem/handoff section. Cover known implementation risks, visual/source gaps, extraction-vs-rewrite uncertainty, project source organization, component/library reuse constraints, reference artifacts, and remaining open questions. Record the current evidence honestly; missing or conflicting facts remain visible in the FrontendDesign artifact.",
      ),
    reference_artifacts: z
      .array(SourceReferenceStringSchema)
      .default([])
      .describe(
        "Compact declared artifact anchors used as evidence. Prefer immutable manifest/reference refs and small editable entrypoints. Do not enumerate dense raw/generated inventories when their committed manifest is the authority.",
      ),
    open_questions: FlexibleStringListSchema.default([]).describe(
      "Only truly unobservable product/API facts that downstream agents must not hallucinate.",
    ),
  })
  .strict()
export type FrontendDesignPayload = z.infer<typeof FrontendDesignPayloadSchema>

export const ToolDesignDirectionSelectionSchema = DesignDirectionSchema.pick({ id: true })

export const FrontendVisualReviewSchema = VisualValidationEvidenceBaseSchema.pick({
  id: true,
  screenshot_sha256: true,
  review_status: true,
  review_summary: true,
})

const pendingReview = { review_status: z.literal("unreviewed") }
export const CapturedVisualEvidenceSchema = z.discriminatedUnion("kind", [
  GreenfieldVisualValidationEvidenceSchema.omit({ review_summary: true }).extend(pendingReview),
  ReferenceVisualValidationEvidenceSchema.omit({ review_summary: true }).extend(pendingReview),
])
export type CapturedVisualEvidence = z.infer<typeof CapturedVisualEvidenceSchema>

const FrontendVisualEvidenceCaptureBaseSchema = z
  .object({
    id: z.string().min(1),
    rendered_entrypoint: z.string().min(1),
    screenshot_artifact: RenderedSkeletonPreviewArtifactSchema,
    viewport: EvidenceViewport,
    location_hash: VisualValidationEvidenceBaseSchema.shape.location_hash,
    capture_mode: VisualValidationEvidenceBaseSchema.shape.capture_mode,
  })
  .strict()

export const FrontendRenderReviewCaptureToolInputSchema = FrontendVisualEvidenceCaptureBaseSchema.extend({
  kind: z.literal("render_review"),
}).strict()

export const FrontendReferenceComparisonCaptureToolInputSchema = FrontendVisualEvidenceCaptureBaseSchema.extend({
  kind: z.literal("reference_comparison"),
  source_reference_artifact: SourceReferenceStringSchema,
}).strict()

export const FrontendVisualEvidenceCaptureToolInputSchema = z.discriminatedUnion("kind", [
  FrontendRenderReviewCaptureToolInputSchema,
  FrontendReferenceComparisonCaptureToolInputSchema,
])

export const FrontendDesignBasicsToolInputSchema = FrontendDesignPayloadSchema.pick({
  design_system: true,
  tech_stack: true,
  final_acceptance_mode: true,
})

const FrontendDesignMarkdownSectionNameSchema = z.enum([
  "frontend_template",
  "fillable_modules",
  "component_inventory",
  "quality_project_contract",
  "material_inventory",
  "visual_consistency_contract",
  "ui_data_contract",
  "completeness_review",
])

export const FrontendDesignMarkdownSectionToolInputSchema = z
  .object({
    section: FrontendDesignMarkdownSectionNameSchema,
    content: z.string().min(1),
  })
  .strict()

const FrontendTemplateCompactItemTargetSchema = z.enum([
  "frontend_template_sections",
  "fillable_module_items",
  "quality_project_items",
  "visual_consistency_items",
  "ui_data_contract_items",
])

export const FrontendDesignCompactItemToolInputSchema = z
  .object({
    target: FrontendTemplateCompactItemTargetSchema,
    item: CompactTemplateItemSchema,
  })
  .strict()

export const FrontendProjectToolInputSchema = FrontendDesignPayloadSchema.shape.frontend_project.removeDefault()

export const FrontendDesignStringItemToolInputSchema = z
  .object({
    value: z.string().min(1),
  })
  .strict()

export const FrontendReferenceArtifactToolInputSchema = z
  .object({
    value: SourceReferenceStringSchema,
  })
  .strict()

export const FrontendVisualRegionBindingManifestToolInputSchema = z
  .object({
    manifest_path: SourceReferenceStringSchema.describe(
      "Project-root-relative JSON manifest path returned by create_visual_region_binding_package.",
    ),
  })
  .strict()

export const FrontendDesignDraftSchema = FrontendDesignPayloadSchema.extend({
  visual_validation_evidence: z.array(z.union([CapturedVisualEvidenceSchema, VisualValidationEvidenceSchema])).default([]),
  template_iteration_notes: z.array(z.string().min(1)).default([]),
  completeness_review: z.string().default(""),
})

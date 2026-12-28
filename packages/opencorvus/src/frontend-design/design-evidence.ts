import { WebpageCaptureViewport } from "@opencorvus-ai/plugin"
import { z } from "zod"

export const FrontendDesignModeSchema = z.enum(["greenfield_original", "reference_parity"])
export type FrontendDesignMode = z.infer<typeof FrontendDesignModeSchema>

function normalizedArtifactPath(input: string): string {
  return input.replaceAll("\\", "/")
}

function artifactBasename(input: string): string {
  const normalized = normalizedArtifactPath(input)
  return normalized.slice(normalized.lastIndexOf("/") + 1).toLowerCase()
}

function isTemporaryCaptureArtifact(input: string): boolean {
  const normalized = normalizedArtifactPath(input).toLowerCase()
  return normalized.includes("/opencorvus-capture/") || normalized.startsWith("opencorvus-capture/")
}

function isRasterScreenshotArtifact(input: string): boolean {
  return /\.(?:png|jpe?g|webp)$/i.test(artifactBasename(input))
}

function isLocalPreviewUrl(input: string): boolean {
  const normalized = normalizedArtifactPath(input)
  if (/^(?:https?:\/\/)?(?:localhost|127\.0\.0\.1|\[::1\])(?:[:/?#]|$)/i.test(normalized)) return true
  try {
    const url = new URL(normalized)
    if (url.protocol !== "http:" && url.protocol !== "https:") return false
    return url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "::1"
  } catch {
    return false
  }
}

function isVisualHtmlSkeletonArtifact(input: string): boolean {
  const normalized = normalizedArtifactPath(input).toLowerCase()
  return (
    normalized === "visual-html-skeleton" ||
    normalized.startsWith("visual-html-skeleton/") ||
    normalized.includes("/visual-html-skeleton/")
  )
}

// Semantic roles come from explicit fields and the DesignResourceManifest.
export const SourceReferenceStringSchema = z.string().min(1)
const SourceReferenceListSchema = z.array(SourceReferenceStringSchema)
export const FrontendProjectEntrypointStringSchema = z.string().min(1)

export const RenderedSkeletonPreviewArtifactSchema = z
  .string()
  .min(1)
  .refine(isVisualHtmlSkeletonArtifact, {
    message: "screenshot_artifact must point to a task-scoped visual-html-skeleton artifact",
  })
  .refine((value) => !isTemporaryCaptureArtifact(value) && !isLocalPreviewUrl(value), {
    message:
      "screenshot_artifact must point to a task-scoped visual-html-skeleton artifact, not temporary or localhost preview output",
  })
  .refine((value) => artifactBasename(value).endsWith(".png"), {
    message: "screenshot_artifact must name a generated PNG (.png) file under visual-html-skeleton",
  })

export const EvidenceViewport = WebpageCaptureViewport.extend({ label: z.string().min(1).default("desktop") })

export const VisualValidationDiffArtifactSchema = z.string().refine(
  value => isVisualHtmlSkeletonArtifact(value) && !isTemporaryCaptureArtifact(value) &&
    !isLocalPreviewUrl(value) && value.endsWith(".comparison.json"),
  "diff_artifact must name the generated visual-html-skeleton comparison manifest",
)

const ComparedImage = z.strictObject({
  path: z.string().min(1),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  crop: z.strictObject({ x: z.literal(0), y: z.literal(0), width: z.number().int().positive(), height: z.number().int().positive() }),
})

export const FrontendComparisonManifest = z.strictObject({
  operation: z.literal("reference-comparison"),
  viewport: EvidenceViewport,
  source: ComparedImage,
  rendered: ComparedImage,
  comparison: z
    .strictObject({
      dimensionsMatch: z.boolean(),
      mismatchedPixels: z.number().int().nonnegative(),
      totalPixels: z.number().int().positive(),
      pixelDiffPercent: z.number().finite().min(0).max(100),
      ssimScore: z.number().finite().min(-1).max(1),
    })
    .superRefine((value, ctx) => {
      if (value.mismatchedPixels > value.totalPixels) {
        ctx.addIssue({
          code: "custom",
          path: ["mismatchedPixels"],
          message: `mismatchedPixels (${value.mismatchedPixels}) cannot exceed totalPixels (${value.totalPixels})`,
        })
      }
    }),
})

const VisualSpecCategory = z.enum([
  "color",
  "typography",
  "spacing",
  "layout",
  "component",
  "interaction",
  "responsive",
])

const VisualSpecSeverity = z.enum(["must", "should"])

export const VisualSpecSchema = z.object({
  id: z.string().min(1).describe("Stable spec id, e.g. 'vis-color-primary', 'vis-comp-nav-button'"),
  category: VisualSpecCategory,
  title: z.string().min(1).describe("Short human label, e.g. 'Primary button background'"),
  requirement: z
    .string()
    .min(1)
    .describe("Concrete constraint value — '#3B82F6', 'Inter 700 24px/32px', '64px header height'"),
  applies_to: z.string().min(1).describe("Target description — component id, CSS selector, section reference"),
  severity: VisualSpecSeverity,
  rationale: z.string().optional().describe("Why this matters (only if non-obvious from the constraint itself)"),
})

export const FlexibleStringListSchema = z.preprocess(
  (value) => {
    if (value == null || value === "") return []
    if (Array.isArray(value)) return value
    if (typeof value !== "string") return [String(value)]
    return value
      .split(/\r?\n/)
      .map((item) => item.replace(/^\s*[-*]\s*/, "").trim())
      .filter(Boolean)
  },
  z.array(z.string().min(1)).default([]),
)

export const ComponentReusePlanItemSchema = z
  .object({
    family_id: z
      .string()
      .min(1)
      .describe(
        "Stable component-family id. Preserve model/source naming when useful; no host-specific prefix is required.",
      ),
    name: z.string().min(1).describe("Human-readable component family name."),
    observed_surface: z.string().min(1).describe("Visible page region or behavior this component family covers."),
    source_refs: z
      .array(SourceReferenceStringSchema)
      .default([])
      .describe("Evidence anchors such as declared artifact refs, source ids, editable files, or screenshot regions."),
    implementation_strategy: z
      .enum(["existing_project_component", "mature_library", "extracted_baseline_defer", "project_specific_component"])
      .describe(
        "Chosen implementation route. Prefer existing_project_component; use mature_library for hard domains; " +
          "use extracted_baseline_defer when the generated DOM/CSS baseline must remain until a parity-preserving replacement exists; project_specific_component is last resort.",
      ),
    reuse_source: z
      .string()
      .min(1)
      .describe(
        "Concrete reuse target. Name one installed package from package.json, one existing project/source file path, or one design-system primitive identifier the agent actually inspected. Put explanations in project_specific_reason, parity_guard, or notes.",
      ),
    mature_library_candidates: z
      .array(z.string().min(1))
      .default([])
      .describe(
        "Candidate maintained libraries for task-declared complex interaction, content, or data surfaces.",
      ),
    props_states: z
      .string()
      .min(1)
      .describe(
        "Props/data/state/variants/interactions frontend_design implemented or projected implementation consumers must preserve during fine-tuning.",
      ),
    replacement_boundary: z
      .string()
      .min(1)
      .describe(
        "What exact skeleton/DOM region can be replaced by this component family, and what must remain intact until parity is proven.",
      ),
    parity_guard: z
      .string()
      .min(1)
      .describe(
        "How frontend_design verified replacement did not regress visual fidelity, plus any implementation fine-tuning verification anchors.",
      ),
    project_specific_reason: z
      .string()
      .default("")
      .describe(
        "Optional reason when implementation_strategy=project_specific_component; explain why existing components and mature libraries do not fit when known.",
      ),
  })
  .strict()

export const BaselineReplacementPlanItemSchema = z
  .object({
    boundary_id: z
      .string()
      .min(1)
      .describe(
        "Stable source-region evolution boundary id. Preserve model/source naming when useful; no host-specific prefix is required.",
      ),
    source_region: z
      .string()
      .min(1)
      .describe("Exact skeleton/source region to refine, replace, or defer, with file/source ids when available."),
    action: z
      .enum(["replace_generated_baseline", "delete_generated_region", "defer_baseline_until_parity"])
      .describe(
        "Whether frontend_design replaced a region, deleted genuinely redundant generated coverage, or temporarily deferred it until parity is safe.",
      ),
    component_family_id: z
      .string()
      .min(1)
      .describe("Component family from component_reuse_plan that owns the replacement/deletion boundary."),
    replacement_strategy: z
      .enum(["existing_project_component", "mature_library", "extracted_baseline_defer", "project_specific_component"])
      .describe(
        "Refinement route. Prefer existing_project_component, then mature_library; project_specific_component is last resort.",
      ),
    reuse_source: z
      .string()
      .min(1)
      .describe(
        "Concrete reuse target for this replacement boundary. Name one installed package from package.json, one existing project/source file path, or one design-system primitive identifier the agent actually inspected. Do not use prose as the value; explanations belong in project_specific_reason, deletion_rule, parity_guard, or notes.",
      ),
    mature_library_candidates: z
      .array(z.string().min(1))
      .default([])
      .describe("Maintained library candidates when replacement_strategy=mature_library."),
    deletion_rule: z
      .string()
      .min(1)
      .describe(
        "What redundant generated DOM/CSS/asset coverage, if any, can be removed once the replacement passes, and what evidence should remain input-only.",
      ),
    source_refs: z
      .array(SourceReferenceStringSchema)
      .default([])
      .describe(
        "Evidence anchors such as declared artifact refs, editable-region slots, or screenshot regions.",
      ),
    parity_guard: z
      .string()
      .min(1)
      .describe("Concrete visual/source checks to run before deleting or replacing a region."),
    project_specific_reason: z
      .string()
      .default("")
      .describe(
        "Optional reason when replacement_strategy=project_specific_component; explain why no project component or mature library fits when known.",
      ),
  })
  .strict()

export const CompactTemplateItemSchema = z
  .object({
    title: z.string().min(1).describe("Short stable heading for this template item."),
    detail: z
      .string()
      .min(1)
      .describe(
        "Concise implementation detail. Keep this short; refer to source artifacts by path instead of pasting dense content.",
      ),
    source_refs: z
      .array(SourceReferenceStringSchema)
      .default([])
      .describe(
        "Evidence anchors such as declared artifact refs, editable-region slots, or screenshot regions.",
      ),
  })
  .strict()

export const MaterialInventoryItemSchema = z
  .object({
    title: z
      .string()
      .min(1)
      .describe(
        "Short stable name for a required material group, such as CSS tokens, assets, fixtures, fonts, or icons.",
      ),
    detail: z
      .string()
      .min(1)
      .describe(
        "What this material contains, why the frontend skeleton or later project needs it, and any ownership or extraction note.",
      ),
    source_refs: z
      .array(SourceReferenceStringSchema)
      .default([])
      .describe(
        "Evidence anchors or file/path ids for this material group. Reference paths/ids instead of dense payloads.",
      ),
  })
  .strict()

export const DesignDirectionSchema = z
  .object({
    id: z
      .string()
      .min(1)
      .regex(/^direction-[a-z0-9][a-z0-9-]*$/, "id must start with 'direction-' and contain only [a-z0-9-]"),
    name: z.string().min(1).describe("Short name for the design direction."),
    concept: z.string().min(1).describe("Product/enterprise design concept and audience fit."),
    evidence_refs: SourceReferenceListSchema.default([]).describe("Rendered, source, or manifest references inspected."),
    tradeoffs: z.string().min(1).describe("Why this direction is strong or weak against the page job and product task criteria."),
    implementation_notes: z.string().min(1).describe("What a projected implementation consumer needs to implement this direction."),
  })
  .strict()

export const AntiSlopReviewItemSchema = z
  .object({
    id: z
      .string()
      .min(1)
      .regex(/^anti-slop-[a-z0-9][a-z0-9-]*$/, "id must start with 'anti-slop-' and contain only [a-z0-9-]"),
    rejected_trait: z.string().min(1).describe("The shallow, generic, or unfit design trait rejected."),
    evidence: z.string().min(1).describe("Resource-backed reason this trait is wrong for the product."),
    correction: z.string().min(1).describe("The selected design or implementation correction."),
  })
  .strict()

export const ImplementationPhase = z.enum([
  "evidence_lock",
  "implementation_scaffold",
  "data_component_transcription",
  "runtime_visual_verification",
  "source_quality_cleanup",
])
type ImplementationPhase = z.infer<typeof ImplementationPhase>

export const ImplementationPhaseOutcomeSchema = z
  .object({
    id: z.string().min(1).describe("Stable phase outcome id, e.g. phase-evidence-lock."),
    phase: ImplementationPhase.describe(
      "Required maintainable handoff phase: evidence lock, implementation scaffold, transcription, runtime/visual verification, or source-quality cleanup.",
    ),
    title: z.string().min(1).describe("Short phase outcome title."),
    deliverable: z
      .string()
      .min(1)
      .describe("Concrete output downstream agents must create, preserve, verify, or audit for this phase."),
    source_refs: z
      .array(SourceReferenceStringSchema)
      .min(1)
      .describe("Evidence, project, screenshot, package, or source-file refs that bind this phase."),
    acceptance: z
      .string()
      .min(1)
      .describe("Observable acceptance condition for this phase, not a component checklist item."),
  })
  .strict()

export const VisualValidationEvidenceBaseSchema = z
  .object({
    id: z.string().min(1).describe("Stable visual validation evidence id, e.g. visual-render-desktop."),
    render_target: z
      .enum(["visual-html-skeleton"])
      .describe(
        "The rendered source surface. Visual baseline acceptance only supports the visual HTML skeleton target.",
      ),
    rendered_entrypoint: z
      .string()
      .min(1)
      .describe("Rendered HTML entrypoint, normally visual-html-skeleton/index.html."),
    screenshot_artifact: RenderedSkeletonPreviewArtifactSchema.describe(
      "Task-scoped rendered PNG preview artifact under visual-html-skeleton produced from rendered_entrypoint; never a copied source reference image or temporary browser capture path.",
    ),
    renderer: z
      .enum(["task_scoped_backend_browser", "node_playwright_static_file", "preview_target_browser"])
      .describe("Renderer/provenance used to produce screenshot_artifact from rendered_entrypoint."),
    viewport: EvidenceViewport,
    location_hash: z
      .string()
      .refine((value) => value === "" || (value.startsWith("#") && !/[\r\n]/.test(value)), {
        message: "location_hash must be empty or a single URL hash beginning with #",
      })
      .default("")
      .describe("Optional deterministic hash route/state applied to rendered_entrypoint for capture and fresh verification."),
    capture_mode: z
      .enum(["viewport", "full_page"])
      .describe(
        "Screenshot capture mode used for screenshot_artifact. Use viewport for a single viewport crop and full_page when the screenshot captures the complete document height.",
      ),
    screenshot_sha256: z
      .string()
      .regex(/^[a-f0-9]{64}$/i, "screenshot_sha256 must be a 64 character hex digest")
      .describe("SHA-256 of the rendered skeleton screenshot artifact."),
    review_status: z
      .enum(["reviewed_no_blocking_debt", "reviewed_with_blocking_debt"])
      .describe("Whether screenshot review found blocking visual debt."),
    review_summary: z
      .string()
      .min(1)
      .describe(
        "Concrete review of the rendered output against its declared acceptance criteria. Do not imply a source-reference comparison unless kind=reference_comparison.",
      ),
  })
  .strict()

export const GreenfieldVisualValidationEvidenceSchema = VisualValidationEvidenceBaseSchema.extend({
  kind: z
    .literal("render_review")
    .describe(
      "Rendered-original review with no source reference, source-reference digest, or visual-diff artifact.",
    ),
}).strict()

export const ReferenceVisualValidationEvidenceSchema = VisualValidationEvidenceBaseSchema.extend({
  kind: z
    .literal("reference_comparison")
    .describe(
      "A rendered comparison requires the declared source reference and its digest, the generated comparison manifest (diff_artifact) and its digest (diff_sha256).",
    ),
  source_reference_artifact: z
    .string()
    .min(1)
    .describe("Exact declared reference artifact used for this rendered comparison."),
  source_reference_sha256: z
    .string()
    .regex(/^[a-f0-9]{64}$/i, "source_reference_sha256 must be a 64 character hex digest")
    .describe("SHA-256 of the declared source reference artifact."),
  diff_sha256: z.string().regex(/^[0-9a-f]{64}$/),
  diff_artifact: VisualValidationDiffArtifactSchema.describe(
    "Task-scoped comparison manifest produced from the rendered and declared reference artifacts.",
  ),
}).strict()

export const VisualValidationEvidenceSchema = z.discriminatedUnion("kind", [
  GreenfieldVisualValidationEvidenceSchema,
  ReferenceVisualValidationEvidenceSchema,
])
export type VisualValidationEvidence = z.infer<typeof VisualValidationEvidenceSchema>

export const VisualValidationEvidenceListDescription =
  "Structured rendered-screenshot evidence for visual-html-skeleton acceptance. Required when frontend_project.role=visual_baseline_input. A render_review records rendered-original inspection without source-reference fields; only a reference_comparison binds the rendered artifact to an explicitly declared source reference, its digest, and the required comparison manifest (diff_artifact) and its digest (diff_sha256). Every item records the rendered entrypoint, task-scoped renderer, rendered PNG screenshot artifact and digest, viewport dimensions, capture mode, and review status. Text-only screenshot paths do not satisfy visual baseline acceptance."

export const CompetitorReferenceEvidenceSchema = z
  .object({
    id: z
      .string()
      .min(1)
      .regex(/^competitor-[a-z0-9][a-z0-9-]*$/, "id must start with 'competitor-' and contain only [a-z0-9-]"),
    evidence_source: z
      .enum(["user_provided", "frontend_research", "deep_research", "task_material"])
      .describe("Where this competitor/design-reference webpage evidence came from; never guessed by frontend_design."),
    source_page_ref: SourceReferenceStringSchema.describe(
      "Frontend Research source-page artifact, URL, or brief ref that motivated this competitor/reference comparison.",
    ),
    competitor_url: z
      .string()
      .url()
      .refine((value) => value.startsWith("http://") || value.startsWith("https://"), {
        message: "competitor_url must be an HTTP(S) webpage URL from user/frontend_research/deep_research/task evidence",
      })
      .describe("Evidence-backed competitor or design-reference webpage URL. Do not invent or infer URLs."),
    screenshot_artifact: SourceReferenceStringSchema.refine(isRasterScreenshotArtifact, {
      message: "competitor screenshot_artifact must be a task/source evidence raster image",
    }).describe("Task-scoped screenshot artifact captured from competitor_url or its materialized evidence."),
    screenshot_sha256: z
      .string()
      .regex(/^[a-f0-9]{64}$/i, "screenshot_sha256 must be a 64 character hex digest"),
    viewport: z.string().min(1).describe("Viewport/device state used for the competitor screenshot."),
    inspected_elements: z
      .array(z.string().min(1))
      .min(1)
      .describe("Concrete competitor page regions/patterns inspected before redesign."),
    influence_on_selected_direction: z
      .string()
      .min(1)
      .describe("How this reference influenced or constrained the selected HTML design draft."),
    source_refs: SourceReferenceListSchema.min(1).describe("Durable evidence refs, briefs, screenshots, or bundles."),
  })
  .strict()

import path from "node:path"
import {
  type FrontendDesignMode,
  FrontendDesignModeSchema,
  type CapturedVisualEvidence,
  type VisualValidationEvidence,
  FrontendDesignBasicsToolInputSchema,
  FrontendDesignMarkdownSectionToolInputSchema,
  FrontendDesignCompactItemToolInputSchema,
  DesignDirectionSchema,
  ToolDesignDirectionSelectionSchema,
  AntiSlopReviewItemSchema,
  CompetitorReferenceEvidenceSchema,
  MaterialInventoryItemSchema,
  FrontendProjectToolInputSchema,
  ComponentReusePlanItemSchema,
  BaselineReplacementPlanItemSchema,
  ImplementationPhaseOutcomeSchema,
  FrontendVisualReviewSchema,
  FrontendDesignStringItemToolInputSchema,
  FrontendReferenceArtifactToolInputSchema,
  FrontendVisualRegionBindingManifestToolInputSchema,
  CapturedVisualEvidenceSchema,
} from "../schema"
import { renderVisualHtmlSkeletonScreenshotForValidation } from "./capture"
import { emptyCollector, type FrontendDesignCollector } from "./model"
import { arrayField, upsertByStringKey, appendUniqueString } from "./draft"
import { materializeFrontendCaptureVisualEvidenceTool } from "./capture-tool"
import { tool } from "ai"
import { z } from "zod"
import { readVisualRegionBindingManifest } from "./files"
import { type VisualRegionBindingManifest } from "../visual-region-binding-schema"
import { frontendDesignFactStatus, analyzeFrontendDesignSnapshot } from "./snapshot"
import { materializeExactTool } from "@/agent/exact-tool-factory"

export function createFrontendDesignOutputTools(
  options: {
    mode: FrontendDesignMode
    artifactRoot?: string
    artifactRootRelative?: string
    workspaceRoot?: string
    taskID: string
  },
  onMaterialize?: (toolID: string) => void,
  renderScreenshot = renderVisualHtmlSkeletonScreenshotForValidation,
) {
  const mode = FrontendDesignModeSchema.parse(options.mode)
  const artifactRoot = path.resolve(options.artifactRoot ?? process.cwd())
  const artifactRootRelative = options.artifactRootRelative
  const workspaceRoot = path.resolve(options.workspaceRoot ?? process.cwd())
  const processIdentity = Object.freeze({ taskID: options.taskID, cwd: workspaceRoot })
  const context = { artifactRoot, artifactRootRelative, workspaceRoot, mode, processIdentity, renderScreenshot }
  let collector = emptyCollector(mode)

  function registerCapture(evidence: CapturedVisualEvidence) {
    const items = arrayField<VisualValidationEvidence | CapturedVisualEvidence>(
      collector.draft,
      "visual_validation_evidence",
    )
    upsertByStringKey(items, evidence, "id")
    collector.semantic_error = undefined
  }

  const materializeCaptureFrontendVisualEvidenceTool = () =>
    materializeFrontendCaptureVisualEvidenceTool(
      { mode, artifactRoot, artifactRootRelative, workspaceRoot, taskID: options.taskID },
      registerCapture,
      { renderScreenshot },
    )

  const toolFactories = {
    update_frontend_basics: () =>
      tool({
        description:
          "Update the required top-level frontend result basics: design system, implementation stack hints, and acceptance mode.",
        inputSchema: FrontendDesignBasicsToolInputSchema,
        execute: async (rawInput) => {
          const input = FrontendDesignBasicsToolInputSchema.parse(rawInput)
          collector.draft.design_system = input.design_system
          collector.draft.tech_stack = input.tech_stack
          collector.draft.final_acceptance_mode = input.final_acceptance_mode
          collector.semantic_error = undefined
          return "OK: frontend basics updated"
        },
      }),

    update_frontend_text: () =>
      tool({
        description:
          "Update one markdown/text section of the frontend result. Use compact, evidence-grounded prose; use update_frontend_item for repeatable rows.",
        inputSchema: FrontendDesignMarkdownSectionToolInputSchema,
        execute: async (rawInput) => {
          const input = FrontendDesignMarkdownSectionToolInputSchema.parse(rawInput)
          collector.draft[input.section] = input.content
          collector.semantic_error = undefined
          return `OK: frontend text section "${input.section}" updated`
        },
      }),

    update_frontend_item: () =>
      tool({
        description:
          "Update one compact frontend result item for template sections, fillable modules, quality project requirements, visual consistency, or UI data. Items are keyed by title.",
        inputSchema: FrontendDesignCompactItemToolInputSchema,
        execute: async (rawInput) => {
          const input = FrontendDesignCompactItemToolInputSchema.parse(rawInput)
          const items = arrayField<typeof input.item>(collector.draft, input.target)
          const mode = upsertByStringKey(items, input.item, "title")
          collector.semantic_error = undefined
          return `OK: frontend item "${input.item.title}" ${mode} in ${input.target} (${items.length} total)`
        },
      }),

    update_frontend_design_direction: () =>
      tool({
        description:
          "Update one evidence-backed product design direction considered before handoff when the declared task calls for alternatives.",
        inputSchema: DesignDirectionSchema,
        execute: async (rawInput) => {
          const input = DesignDirectionSchema.parse(rawInput)
          const items = arrayField<typeof input>(collector.draft, "design_directions")
          const mode = upsertByStringKey(items, input, "id")
          collector.semantic_error = undefined
          return `OK: frontend design direction "${input.id}" ${mode} (${items.length} total)`
        },
      }),

    select_frontend_design_direction: () =>
      tool({
        description:
          "Select the registered design direction declared implementation consumers should implement. The id must match a direction registered with update_frontend_design_direction.",
        inputSchema: ToolDesignDirectionSelectionSchema,
        execute: async (rawInput) => {
          const input = ToolDesignDirectionSelectionSchema.parse(rawInput)
          const directions = arrayField<z.infer<typeof DesignDirectionSchema>>(collector.draft, "design_directions")
          if (!directions.some((item) => item.id === input.id)) {
            return `Error: selected design direction "${input.id}" is not registered. Call update_frontend_design_direction first.`
          }
          collector.draft.selected_design_direction_id = input.id
          collector.semantic_error = undefined
          return `OK: frontend design direction selected (${input.id})`
        },
      }),

    update_frontend_anti_slop_review: () =>
      tool({
        description:
          "Update one rejected-traits review row naming a shallow/generic design trait rejected from the selected direction and the resource-backed correction.",
        inputSchema: AntiSlopReviewItemSchema,
        execute: async (rawInput) => {
          const input = AntiSlopReviewItemSchema.parse(rawInput)
          const items = arrayField<typeof input>(collector.draft, "anti_slop_review")
          const mode = upsertByStringKey(items, input, "id")
          collector.semantic_error = undefined
          return `OK: rejected-traits review "${input.id}" ${mode} (${items.length} total)`
        },
      }),

    update_frontend_competitor_reference: () =>
      tool({
        description:
          "Update one evidence-backed competitor or design-reference row declared by the task. The URL must come from user input, frontend_research, deep_research, or task material evidence; never invent URLs.",
        inputSchema: CompetitorReferenceEvidenceSchema,
        execute: async (rawInput) => {
          const input = CompetitorReferenceEvidenceSchema.parse(rawInput)
          const items = arrayField<typeof input>(collector.draft, "competitor_reference_evidence")
          const mode = upsertByStringKey(items, input, "id")
          collector.semantic_error = undefined
          return `OK: competitor reference evidence "${input.id}" ${mode} (${items.length} total)`
        },
      }),

    update_frontend_material: () =>
      tool({
        description:
          "Update one material/asset inventory item. Include CSS/tokens, assets, data fixtures, text samples, icons, fonts, or dense resources needed for reproduction.",
        inputSchema: MaterialInventoryItemSchema,
        execute: async (rawInput) => {
          const input = MaterialInventoryItemSchema.parse(rawInput)
          const items = arrayField<typeof input>(collector.draft, "material_inventory_items")
          const mode = upsertByStringKey(items, input, "title")
          collector.semantic_error = undefined
          return `OK: frontend material "${input.title}" ${mode} (${items.length} total)`
        },
      }),

    update_frontend_project: () =>
      tool({
        description:
          "Update the concrete frontend project/skeleton output metadata, including role, root, source package, entrypoints, generation tool, and notes.",
        inputSchema: FrontendProjectToolInputSchema,
        execute: async (rawInput) => {
          collector.draft.frontend_project = FrontendProjectToolInputSchema.parse(rawInput)
          collector.semantic_error = undefined
          return `OK: frontend project updated (${collector.draft.frontend_project.role})`
        },
      }),

    update_frontend_component_reuse: () =>
      tool({
        description: "Update one structured component-family reuse plan item. Items are keyed by family_id.",
        inputSchema: ComponentReusePlanItemSchema,
        execute: async (rawInput) => {
          const input = ComponentReusePlanItemSchema.parse(rawInput)
          const items = arrayField<typeof input>(collector.draft, "component_reuse_plan")
          const mode = upsertByStringKey(items, input, "family_id")
          collector.semantic_error = undefined
          return `OK: component reuse "${input.family_id}" ${mode} (${items.length} total)`
        },
      }),

    update_frontend_baseline: () =>
      tool({
        description:
          "Update one source-region baseline replacement/evolution plan item. Items are keyed by boundary_id.",
        inputSchema: BaselineReplacementPlanItemSchema,
        execute: async (rawInput) => {
          const input = BaselineReplacementPlanItemSchema.parse(rawInput)
          const items = arrayField<typeof input>(collector.draft, "baseline_replacement_plan")
          const mode = upsertByStringKey(items, input, "boundary_id")
          collector.semantic_error = undefined
          return `OK: baseline replacement "${input.boundary_id}" ${mode} (${items.length} total)`
        },
      }),

    update_frontend_phase: () =>
      tool({
        description:
          "Update one maintainable-replacement implementation phase outcome. Required phases are keyed by phase.",
        inputSchema: ImplementationPhaseOutcomeSchema,
        execute: async (rawInput) => {
          const input = ImplementationPhaseOutcomeSchema.parse(rawInput)
          const items = arrayField<typeof input>(collector.draft, "implementation_phase_outcomes")
          const mode = upsertByStringKey(items, input, "phase")
          collector.semantic_error = undefined
          return `OK: implementation phase "${input.phase}" ${mode} (${items.length} total)`
        },
      }),

    capture_frontend_visual_evidence: materializeCaptureFrontendVisualEvidenceTool,

    update_frontend_visual_evidence: () =>
      tool({
        description:
          "Record your review of an inspected capture. Copy id and screenshot_sha256 from the latest capture receipt. Recapturing resets review.",
        inputSchema: FrontendVisualReviewSchema,
        execute: async (rawInput) => {
          const review = FrontendVisualReviewSchema.parse(rawInput)
          const rows = collector.draft.visual_validation_evidence ?? []
          const item = rows.find((candidate) => candidate.id === review.id)
          if (!item) return `Error: capture visual evidence "${review.id}" before reviewing it.`
          if (item.screenshot_sha256 !== review.screenshot_sha256) {
            return `Error: visual evidence "${review.id}" review does not match the current screenshot_sha256.`
          }
          upsertByStringKey(rows, { ...item, ...review }, "id")
          collector.semantic_error = undefined
          return `OK: visual evidence "${review.id}" ${review.review_status} (${review.screenshot_sha256})`
        },
      }),

    update_frontend_iteration_note: () =>
      tool({
        description: "Update frontend review-pass notes. Repeated identical notes are ignored.",
        inputSchema: FrontendDesignStringItemToolInputSchema,
        execute: async (rawInput) => {
          const input = FrontendDesignStringItemToolInputSchema.parse(rawInput)
          const items = arrayField<string>(collector.draft, "template_iteration_notes")
          const mode = appendUniqueString(items, input.value)
          collector.semantic_error = undefined
          return `OK: frontend iteration note ${mode} (${items.length} total)`
        },
      }),

    update_frontend_reference: () =>
      tool({
        description:
          "Update one canonical source/reference artifact path or id used as evidence. Repeated identical references are ignored. Use capture_frontend_visual_evidence for skeleton previews and update_frontend_visual_evidence for the review of that version.",
        inputSchema: FrontendReferenceArtifactToolInputSchema,
        execute: async (rawInput) => {
          const input = FrontendReferenceArtifactToolInputSchema.parse(rawInput)
          const items = arrayField<string>(collector.draft, "reference_artifacts")
          const mode = appendUniqueString(items, input.value)
          collector.semantic_error = undefined
          return `OK: frontend reference ${mode} (${items.length} total)`
        },
      }),

    update_frontend_visual_region_binding: () =>
      tool({
        description:
          "Register one structured VisualRegionBinding manifest produced by create_visual_region_binding_package. Use the manifestPath returned by that tool; this reads the JSON manifest and stores verified crop rows for projected planning consumers that bind reference_coverage.",
        inputSchema: FrontendVisualRegionBindingManifestToolInputSchema,
        execute: async (rawInput) => {
          const input = FrontendVisualRegionBindingManifestToolInputSchema.parse(rawInput)
          const manifest = readVisualRegionBindingManifest(workspaceRoot, input.manifest_path)
          const items = arrayField<VisualRegionBindingManifest>(collector.draft, "visual_region_bindings")
          const mode = upsertByStringKey(items, manifest, "manifest_path")
          collector.semantic_error = undefined
          return `OK: frontend visual region binding ${mode} (${manifest.regions.length} regions from ${manifest.manifest_path})`
        },
      }),

    update_frontend_question: () =>
      tool({
        description: "Update one truly unobservable open question. Repeated identical questions are ignored.",
        inputSchema: FrontendDesignStringItemToolInputSchema,
        execute: async (rawInput) => {
          const input = FrontendDesignStringItemToolInputSchema.parse(rawInput)
          const items = arrayField<string>(collector.draft, "open_questions")
          const mode = appendUniqueString(items, input.value)
          collector.semantic_error = undefined
          return `OK: frontend open question ${mode} (${items.length} total)`
        },
      }),

    inspect_frontend_result_status: () =>
      tool({
        description:
          "Inspect the current frontend fact snapshot after update_* calls, including missing fragments and validation findings.",
        inputSchema: z.object({}).strict(),
        execute: async () => frontendDesignFactStatus(collector, context),
      }),
  }

  return {
    materializeExact: (toolID: string) => materializeExactTool(toolFactories, toolID, onMaterialize),
    getCollector(): FrontendDesignCollector {
      return {
        mode,
        draft: structuredClone(collector.draft),
        semantic_error: collector.semantic_error,
      }
    },
    async snapshotCurrent() {
      return analyzeFrontendDesignSnapshot({ ...context, collector })
    },
    restoreCaptureReceipt(output: string) {
      // Replaying the renderer would replace the exact file that the reviewer inspected.
      if (!output.startsWith("{")) return
      const receipt = JSON.parse(output)
      if (receipt.ok === true) registerCapture(CapturedVisualEvidenceSchema.parse(receipt.evidence))
    },
    reset() {
      collector = emptyCollector(mode)
    },
  }
}

import { type FrontendDesignCollector } from "./model"
import { type FrontendSnapshotContext } from "./snapshot-context"
import {
  frontendDraftMissingFields,
  normalizeFrontendDesignPayload,
  normalizeFrontendDesignDraft,
  normalizeProjectRootForReport,
  referencesVisualHtmlSkeletonRoot,
  isValidVisualHtmlSkeletonRoot,
} from "./draft"
import { type FrontendDesignPayload, FrontendDesignPayloadSchema, ImplementationPhase } from "../schema"
import { inspectVisualEvidence, formatVisualEvidenceDiagnostic } from "./evidence"
import {
  resolveWorkspaceReportPath,
  isDirectory,
  resolveProjectRootRelativeFile,
  isReadableFile,
  readPackageDependencies,
  reuseSourceNamesInstalledPackageOrExistingPath,
} from "./files"

export async function frontendDesignFactStatus(
  collector: FrontendDesignCollector,
  options: FrontendSnapshotContext,
): Promise<string> {
  const { missing, status, error, issues } = await analyzeFrontendDesignSnapshot({ ...options, collector })
  return JSON.stringify({
    status,
    missing_fields: missing,
    issues: issues.length ? issues : error ? [{ code: status, path: [], message: error }] : [],
    evidence:
      collector.draft.visual_validation_evidence?.map(({ id, screenshot_sha256, review_status }) => ({
        id,
        screenshot_sha256,
        review_status,
      })) ?? [],
  })
}

export async function analyzeFrontendDesignSnapshot(
  input: FrontendSnapshotContext & { collector: FrontendDesignCollector },
) {
  const missing = frontendDraftMissingFields(input.collector)
  const validation = FrontendDesignPayloadSchema.safeParse(normalizeFrontendDesignDraft(input.collector.draft))
  const issues = validation.error?.issues.map(({ code, path, message }) => ({ code, path, message })) ?? []
  const result = (
    status: "incomplete" | "snapshot_validation_findings" | "complete",
    error?: string,
    design?: FrontendDesignPayload,
  ) => {
    input.collector.semantic_error = error
    return { missing, status, error, issues, design }
  }
  if (missing.length) return result("incomplete", `frontend template fragments are incomplete: ${missing.join("; ")}`)

  if (!validation.success) return result("snapshot_validation_findings", validation.error.message)
  let design: FrontendDesignPayload
  try {
    design = normalizeFrontendDesignPayload(validation.data, input.mode)
    await inspectFrontendDesignSnapshot(design, input)
  } catch (err) {
    return result("snapshot_validation_findings", err instanceof Error ? err.message : String(err))
  }
  return result("complete", undefined, design)
}

async function inspectFrontendDesignSnapshot(
  design: FrontendDesignPayload,
  options: FrontendSnapshotContext,
): Promise<void> {
  const requiredRenderedFields = [
    ["frontend_template", design.frontend_template],
    ["fillable_modules", design.fillable_modules],
    ["quality_project_contract", design.quality_project_contract],
    ["material_inventory", design.material_inventory],
    ["visual_consistency_contract", design.visual_consistency_contract],
    ["ui_data_contract", design.ui_data_contract],
  ] as const
  for (const [key, value] of requiredRenderedFields) {
    if (!value.trim())
      throw new Error(`${key} is required; provide concise markdown or the matching structured *_items field`)
  }
  if (design.design_directions.length > 0 && !design.selected_design_direction_id.trim()) {
    throw new Error(
      "selected_design_direction_id is required when design_directions are recorded; select the direction declared implementation consumers should implement.",
    )
  }
  if (design.selected_design_direction_id.trim()) {
    const ids = new Set(design.design_directions.map((item) => item.id))
    if (!ids.has(design.selected_design_direction_id)) {
      throw new Error(
        `selected_design_direction_id "${design.selected_design_direction_id}" does not match any recorded design_directions id.`,
      )
    }
  }
  if (
    design.final_acceptance_mode === "maintainable_replacement_required" &&
    design.frontend_project.role === "visual_baseline_input"
  ) {
    throw new Error(
      "final_acceptance_mode=maintainable_replacement_required conflicts with frontend_project.role=visual_baseline_input; " +
        "report a real implementation_target scaffold or role=blocked with the missing implementation/screenshot evidence.",
    )
  }
  if (
    design.final_acceptance_mode === "visual_baseline_allowed" &&
    design.frontend_project.role !== "visual_baseline_input"
  ) {
    throw new Error(
      "visual_baseline_allowed requires frontend_project.role=visual_baseline_input and rendered review evidence.",
    )
  }
  const normalizedProjectRoot = normalizeProjectRootForReport(design.frontend_project.project_root)
  if (
    design.frontend_project.role === "implementation_target" &&
    referencesVisualHtmlSkeletonRoot(normalizedProjectRoot)
  ) {
    throw new Error(
      "frontend_project.role=implementation_target cannot point at visual-html-skeleton; " +
        "visual-html-skeleton is a static visual baseline/source artifact. Use role=visual_baseline_input for a validated visual-baseline workflow, or report a real maintainable implementation target / role=blocked for production tasks.",
    )
  }
  if (
    design.frontend_project.role === "visual_baseline_input" &&
    !isValidVisualHtmlSkeletonRoot(normalizedProjectRoot, options.artifactRootRelative)
  ) {
    throw new Error(
      "frontend_project.role=visual_baseline_input requires frontend_project.project_root to point at visual-html-skeleton; " +
        "do not record traversed paths, evidence packages, or unrelated source roots as the visual baseline project root.",
    )
  }
  const findings = await inspectVisualEvidence(design, options)
  if (findings.length) throw new Error(findings.map(formatVisualEvidenceDiagnostic).join("\n"))
  if (design.final_acceptance_mode === "maintainable_replacement_required") {
    assertMaintainablePhaseOutcomes(design)
  }
  if (design.frontend_project.role === "implementation_target") {
    const projectRoot = assertImplementationTargetEntrypoints(design, options.workspaceRoot)
    assertConcreteReuseSourceEvidence(design, projectRoot)
  }
}

function assertMaintainablePhaseOutcomes(design: FrontendDesignPayload): void {
  const present = new Set(design.implementation_phase_outcomes.map((item) => item.phase))
  const missing = ImplementationPhase.options.filter((phase) => !present.has(phase))
  if (missing.length > 0) {
    throw new Error(
      "final_acceptance_mode=maintainable_replacement_required requires structured implementation_phase_outcomes covering " +
        `${ImplementationPhase.options.join(", ")}. Missing ${missing.join(", ")}.`,
    )
  }
}

function assertImplementationTargetEntrypoints(design: FrontendDesignPayload, workspaceRoot: string): string {
  const project = design.frontend_project
  if (!project.project_root.trim()) {
    throw new Error("frontend_project.role=implementation_target requires a non-empty project_root.")
  }
  if (project.entrypoints.length === 0) {
    throw new Error(
      "frontend_project.role=implementation_target requires at least one project-root-relative entrypoint.",
    )
  }
  const projectRoot = resolveWorkspaceReportPath(workspaceRoot, project.project_root)
  if (!projectRoot || !isDirectory(projectRoot)) {
    throw new Error(
      `frontend_project.role=implementation_target requires project_root to resolve to an existing directory under the workspace: ${project.project_root}`,
    )
  }
  const missingEntrypoints = project.entrypoints.filter((entrypoint) => {
    const entrypointFile = resolveProjectRootRelativeFile(projectRoot, entrypoint)
    return !entrypointFile || !isReadableFile(entrypointFile)
  })
  if (missingEntrypoints.length > 0) {
    throw new Error(
      "frontend_project.role=implementation_target requires every entrypoint to be a real project-root-relative file; missing or invalid: " +
        missingEntrypoints.join(", "),
    )
  }
  return projectRoot
}

function assertConcreteReuseSourceEvidence(design: FrontendDesignPayload, projectRoot: string): void {
  const packageDeps = readPackageDependencies(projectRoot)
  const invalid: string[] = []
  for (const item of design.component_reuse_plan) {
    if (item.implementation_strategy === "mature_library") {
      if (!reuseSourceNamesInstalledPackageOrExistingPath(item.reuse_source, projectRoot, packageDeps)) {
        invalid.push(`component_reuse_plan.${item.family_id}.reuse_source=${item.reuse_source}`)
      }
    }
    if (item.implementation_strategy === "existing_project_component") {
      if (!reuseSourceNamesInstalledPackageOrExistingPath(item.reuse_source, projectRoot, packageDeps)) {
        invalid.push(`component_reuse_plan.${item.family_id}.reuse_source=${item.reuse_source}`)
      }
    }
  }
  for (const item of design.baseline_replacement_plan) {
    if (item.replacement_strategy === "mature_library" || item.replacement_strategy === "existing_project_component") {
      if (!reuseSourceNamesInstalledPackageOrExistingPath(item.reuse_source, projectRoot, packageDeps)) {
        invalid.push(`baseline_replacement_plan.${item.boundary_id}.reuse_source=${item.reuse_source}`)
      }
    }
  }
  if (invalid.length > 0) {
    throw new Error(
      "maintainable implementation reuse sources must bind to an installed package in project_root/package.json or an existing project source file; invalid: " +
        invalid.join(", "),
    )
  }
}

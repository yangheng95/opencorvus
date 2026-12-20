import { ImplementationPhase } from "../schema"
import path from "node:path"
import { type FrontendDesignPayload, type FrontendDesignMode } from "../schema"
import { type FrontendDesignDraftState, type FrontendDesignDraft, type FrontendDesignCollector } from "./model"

function renderNamedItems(
  title: string,
  items: readonly {
    title: string
    detail: string
    source_refs?: string[]
  }[],
): string {
  if (items.length === 0) return ""
  const lines = [`## ${title}`]
  for (const item of items) {
    lines.push(`- ${item.title}: ${item.detail}`)
    if (item.source_refs && item.source_refs.length > 0) {
      lines.push(`  - source_refs: ${item.source_refs.join(", ")}`)
    }
  }
  return lines.join("\n")
}

function renderComponentInventoryFromReusePlan(
  items: readonly FrontendDesignPayload["component_reuse_plan"][number][],
): string {
  if (items.length === 0) return ""
  return [
    "Component-family cross-check.",
    "Do not treat this field as a standalone component checklist; use component_reuse_plan, quality_project_contract, completeness_review, open_questions, and named source artifacts for implementation decisions.",
    `Reuse families captured: ${items.map((item) => item.family_id).join(", ")}`,
  ].join("\n")
}

function renderQualityProjectContract(design: FrontendDesignPayload, mode: FrontendDesignMode): string {
  if (design.frontend_project.role === "visual_baseline_input") {
    if (mode === "greenfield_original") {
      return [
        "## Original Visual HTML Design",
        "- Current deliverable: a source-editable static HTML/CSS design whose authority is the explicit task, product, system, API, interaction, and supplied material contracts.",
        "- The rendered evidence proves that the authored design was inspected at the declared viewport; it does not claim parity with an absent source screenshot.",
        "- Projected implementation consumers should transcribe the reviewed design into maintainable project source while preserving its declared behavior and visual contract.",
        "- The HTML design is not the acceptance app root unless the active task explicitly declares it as the implementation target.",
      ].join("\n")
    }
    const declaredReferences = design.visual_validation_evidence
      .filter((item) => item.kind === "reference_comparison")
      .map((item) => item.source_reference_artifact)
    return [
      "## Reference-Grounded Visual HTML Design",
      "- Current deliverable: a source-editable static HTML/CSS design reviewed against explicitly declared reference evidence.",
      `- Declared comparison authority: ${declaredReferences.join(", ") || "none recorded"}.`,
      "- Tokens, layout, content, assets, and state visuals must cite declared evidence rather than an inferred package path.",
      "- Active-package consumers may plan, implement, or review this design only through its explicit handoff and evidence refs.",
      "- The HTML design is not an implementation target or acceptance app root unless the active task explicitly declares it as such.",
    ].join("\n")
  }
  if (design.final_acceptance_mode === "visual_baseline_allowed") {
    return [
      "## Visual Design Handoff Incomplete",
      "- The selected acceptance mode requires `frontend_project.role=visual_baseline_input` with source-editable HTML/CSS and structured rendered evidence.",
      "- The recorded project facts do not satisfy that declared output shape; downstream consumers should treat the handoff as incomplete context.",
      "- Frontend design should provide editable entrypoints, owned styles/assets, and mode-appropriate rendered evidence; missing items remain visible findings.",
    ].join("\n")
  }
  const lines = [
    "## Maintainable Target Project",
    "- The frontend-design high-fidelity skeleton project is source evidence, not the implementation target.",
    "- Projected implementation consumers should preserve the readable target-project source ownership frontend_design delivered: React/Vue components, data modules, CSS modules/sidecars, asset references, runtime entrypoints, and verification commands.",
    "- Repeated rows/cards/items must be rendered from arrays and component loops.",
    "- Complex controls must follow component_reuse_plan; use baseline_replacement_plan only for specifically named raw/generated regions that need in-place evolution.",
  ]
  if (design.component_reuse_plan.length > 0) {
    lines.push("", "## Component Targets")
    for (const item of design.component_reuse_plan) {
      lines.push(`- ${item.family_id}: ${item.name} via ${item.implementation_strategy} (${item.reuse_source})`)
    }
  }
  if (design.baseline_replacement_plan.length > 0) {
    lines.push("", "## Baseline Replacement Boundaries")
    for (const item of design.baseline_replacement_plan) {
      lines.push(`- ${item.boundary_id}: ${item.action} using ${item.component_family_id}`)
    }
  }
  return lines.join("\n")
}

export function normalizeFrontendDesignPayload(
  design: FrontendDesignPayload,
  mode: FrontendDesignMode,
): FrontendDesignPayload {
  const next = {
    ...design,
    frontend_project: design.frontend_project,
  }
  next.frontend_template =
    next.frontend_template.trim() || renderNamedItems("Frontend Template", next.frontend_template_sections)
  next.fillable_modules =
    next.fillable_modules.trim() || renderNamedItems("Fillable Modules", next.fillable_module_items)
  next.component_inventory =
    next.component_inventory.trim() || renderComponentInventoryFromReusePlan(next.component_reuse_plan)
  next.quality_project_contract =
    next.quality_project_contract.trim() ||
    renderNamedItems("Quality Project Contract", next.quality_project_items) ||
    renderQualityProjectContract(next, mode)
  next.material_inventory =
    next.material_inventory.trim() || renderNamedItems("Material Inventory", next.material_inventory_items)
  next.visual_consistency_contract =
    next.visual_consistency_contract.trim() ||
    renderNamedItems("Visual Consistency Contract", next.visual_consistency_items)
  next.ui_data_contract =
    next.ui_data_contract.trim() || renderNamedItems("UI Data Contract", next.ui_data_contract_items)
  return next
}

export function normalizeProjectRootForReport(projectRoot: string): string {
  return normalizeReportPath(projectRoot)
}

export function normalizeReportPath(value: string): string {
  const normalized = path.posix.normalize(value.replaceAll("\\", "/").trim())
  if (normalized === ".") return ""
  return normalized.replace(/^\.\/+/, "").replace(/\/+$/, "")
}

export function referencesVisualHtmlSkeletonRoot(normalizedProjectRoot: string): boolean {
  const root = normalizedProjectRoot.toLowerCase()
  const windowsEquivalentRoot = stripWindowsEquivalentSegmentSuffixes(root)
  return (
    root.split("/").includes("visual-html-skeleton") ||
    windowsEquivalentRoot.split("/").includes("visual-html-skeleton")
  )
}

export function isValidVisualHtmlSkeletonRoot(normalizedProjectRoot: string, artifactRootRelative?: string): boolean {
  const root = normalizedProjectRoot.toLowerCase()
  if (root === ".." || root.startsWith("../")) return false
  if (root === "visual-html-skeleton") return true
  if (!artifactRootRelative) return false
  const fdRoot = normalizeReportPath(artifactRootRelative).toLowerCase()
  return root === `${fdRoot}/visual-html-skeleton`
}

function stripWindowsEquivalentSegmentSuffixes(normalizedPath: string): string {
  return normalizedPath
    .split("/")
    .map((segment) => segment.replace(/[ .]+$/g, ""))
    .join("/")
}

function parseMaybeStringArray(value: unknown): unknown {
  if (Array.isArray(value)) return value
  if (typeof value !== "string") return value
  const trimmed = value.trim()
  if (!trimmed) return []
  if (!trimmed.startsWith("[")) return value
  try {
    const parsed = JSON.parse(trimmed)
    return Array.isArray(parsed) ? parsed : value
  } catch {
    return value
  }
}

export function normalizeFrontendDesignDraft(input: unknown): unknown {
  if (!input || typeof input !== "object" || Array.isArray(input)) return input
  const source = input as Record<string, unknown>
  const normalized: Record<string, unknown> = { ...source }

  // Some providers flatten a nested tool object into keys like
  // `frontend_project<arg_key>status`; rebuild that object before Zod parsing.
  const frontendProject: Record<string, unknown> = {
    ...(source.frontend_project &&
    typeof source.frontend_project === "object" &&
    !Array.isArray(source.frontend_project)
      ? (source.frontend_project as Record<string, unknown>)
      : {}),
  }
  let sawFlattenedFrontendProject = false
  for (const [key, value] of Object.entries(source)) {
    const match = /^frontend_project<arg_key>(.+)$/.exec(key)
    if (!match) continue
    sawFlattenedFrontendProject = true
    const field = match[1]
    frontendProject[field] = field === "entrypoints" || field === "notes" ? parseMaybeStringArray(value) : value
    delete normalized[key]
  }
  if (sawFlattenedFrontendProject || source.frontend_project) {
    normalized.frontend_project = frontendProject
  }
  return normalized
}

function hasText(value: unknown): boolean {
  return typeof value === "string" && value.trim().length > 0
}

function hasItems(value: unknown): boolean {
  return Array.isArray(value) && value.length > 0
}

export function arrayField<T>(draft: FrontendDesignDraftState, key: keyof FrontendDesignDraft): T[] {
  const record = draft as Record<string, unknown>
  const existing = record[key as string]
  if (Array.isArray(existing)) return existing as T[]
  const created: T[] = []
  record[key as string] = created
  return created
}

export function upsertByStringKey<T extends Record<string, unknown>>(
  items: T[],
  item: T,
  key: keyof T,
): "registered" | "overwritten" {
  const value = item[key]
  const idx = items.findIndex((existing) => existing[key] === value)
  if (idx >= 0) {
    items[idx] = item
    return "overwritten"
  }
  items.push(item)
  return "registered"
}

export function appendUniqueString(list: string[], value: string): "registered" | "already_registered" {
  if (list.includes(value)) return "already_registered"
  list.push(value)
  return "registered"
}

export function frontendDraftMissingFields({ draft, mode }: FrontendDesignCollector): string[] {
  const missing: string[] = []
  for (const field of ["design_system", "final_acceptance_mode", "completeness_review"] as const)
    if (!hasText(draft[field])) missing.push(field)
  for (const field of [
    "tech_stack",
    "component_reuse_plan",
    "material_inventory_items",
    "template_iteration_notes",
  ] as const)
    if (!hasItems(draft[field])) missing.push(field)
  for (const [field, items] of [
    ["frontend_template", "frontend_template_sections"],
    ["fillable_modules", "fillable_module_items"],
    ["visual_consistency_contract", "visual_consistency_items"],
    ["ui_data_contract", "ui_data_contract_items"],
  ] as const) {
    if (!hasText(draft[field]) && !hasItems(draft[items])) missing.push(field)
  }
  if (hasItems(draft.design_directions) && !hasText(draft.selected_design_direction_id))
    missing.push("selected_design_direction_id")
  if (draft.final_acceptance_mode === "maintainable_replacement_required") {
    const recorded = new Set(draft.implementation_phase_outcomes?.map((item) => item.phase))
    for (const phase of ImplementationPhase.options)
      if (!recorded.has(phase)) missing.push(`implementation_phase_outcomes.${phase}`)
  }
  if (
    (draft.frontend_project?.role === "visual_baseline_input" || mode === "reference_parity") &&
    !hasItems(draft.visual_validation_evidence)
  )
    missing.push("visual_validation_evidence")
  for (const evidence of draft.visual_validation_evidence ?? [])
    if (evidence.review_status === "unreviewed") missing.push(`visual_validation_evidence.${evidence.id}.review_status`)
  return missing
}

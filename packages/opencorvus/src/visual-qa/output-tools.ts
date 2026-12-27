import { tool } from "ai"
import z from "zod"
import { factCheckRegistrationTool, type FactCheckCollector } from "@/fact-check/registration"
import { visualQaOpenBlockingFindings, visualQaReferenceRegionAuthorityIssues, visualReviewConsistencyFindings } from "./acceptance-semantics"
import { annotateVisualQaProblemDomRegion } from "./annotated-screenshot"
import { assertVisualQaEvidence, formatVisualQaArtifactLocator } from "./evidence"
import { parseVisualQaReferenceRegionKey } from "./reference-region-key"
import {
  VisualQaCheckItemSchema,
  VisualQaCoverageSchema,
  VisualQaEvidenceSchema,
  VisualQaFindingSchema,
  VisualQaProblemDomRegionSchema,
  VisualQaProductionBlockerSchema,
  VisualQaReferenceParitySchema,
  VisualReviewSchema,
  VisualQaUnresolvedCodeModuleProblemSchema,
  type VisualReview,
} from "./schema"
import { bindStageToolMaterializer } from "@/agent/stage-tool-materializer"
import { materializeExactTool } from "@/agent/exact-tool-factory"
import { type VisualQaOutputToolContext, visualQaLocatorInputIssues, pairedLocatorRows, visualQaToolResultAcceptanceIssues, visualQaCheckGraphIssues } from "./output-validation"

export { type VisualQaOutputToolContext } from "./output-validation"

function limitSummary(text: string): string {
  const normalized = text.replace(/\s+/g, " ").trim()
  return normalized.length <= 280 ? normalized : normalized.slice(0, 277).trimEnd() + "..."
}

function requireReportString(value: string, label: string): string {
  if (!value.trim()) throw new Error(`${label} is missing`)
  return value.trim()
}

export interface VisualQaCollector extends FactCheckCollector {
  check_items: VisualReview["check_items"]
  coverage: VisualReview["coverage"]
  findings: VisualReview["findings"]
  production_blockers: VisualReview["production_blockers"]
  unresolved_code_module_problems: VisualReview["unresolved_code_module_problems"]
  problem_dom_regions: VisualReview["problem_dom_regions"]
  evidence: VisualReview["evidence"]
  reference_parity: VisualReview["reference_parity"]
  open_questions: VisualReview["open_questions"]
  judgment?: {
    accepted: boolean
    summary: string
  }
}

function emptyCollector(context: VisualQaOutputToolContext): VisualQaCollector {
  return {
    check_items: [],
    coverage: [],
    findings: [],
    production_blockers: [],
    unresolved_code_module_problems: [],
    problem_dom_regions: [],
    evidence: [],
    reference_parity: {
      required: context.referenceParityRequired === true,
      required_regions: [...(context.requiredReferenceRegions ?? [])],
      reference_comparison_evidence_refs: [],
      missing_regions: [],
      blocker_ids: [],
    },
    open_questions: [],
    fact_check_items: [],
  }
}

function upsertByID<T extends { id: string }>(items: T[], item: T): "registered" | "overwritten" {
  const existingIdx = items.findIndex((row) => row.id === item.id)
  if (existingIdx >= 0) {
    items[existingIdx] = item
    return "overwritten"
  }
  items.push(item)
  return "registered"
}

async function summarizeVisualReviewFeedback(
  report: VisualReview,
  context: VisualQaOutputToolContext,
) {
  const graphIssues = visualQaCheckGraphIssues(report, context)
  const blockers = [...visualReviewConsistencyFindings(report), ...graphIssues]
  blockers.push(...(await visualQaToolResultAcceptanceIssues(report, context)))
  if (report.accepted === false && report.production_blockers.length === 0 && visualQaOpenBlockingFindings(report).length === 0) {
    blockers.push("accepted=false was recorded without production_blockers or open critical/major findings.")
  }
  const referenceParityRequired = context.referenceParityRequired === true
  blockers.push(
    ...visualQaReferenceRegionAuthorityIssues(report, referenceParityRequired, context.requiredReferenceRegions ?? []),
  )
  if (referenceParityRequired) {
    const rawReferenceComparisonRefs = report.reference_parity.reference_comparison_evidence_refs
    const requiredRegions = new Set(context.requiredReferenceRegions ?? [])
    const requiredRegionKeys = [...requiredRegions].sort()
    if (report.accepted && requiredRegionKeys.length === 0) {
      blockers.push("accepted=true was recorded for required reference parity without required reference regions.")
    }
    if (report.accepted && rawReferenceComparisonRefs.length === 0) {
      blockers.push(
        "accepted=true was recorded for required reference parity without reference_comparison_evidence_refs.",
      )
    }
    if (report.accepted && report.reference_parity.missing_regions.length > 0) {
      blockers.push(
        `accepted=true was recorded with reference_parity.missing_regions: ${report.reference_parity.missing_regions.join(", ")}.`,
      )
    }
    if (report.accepted && report.reference_parity.blocker_ids.length > 0) {
      blockers.push(
        `accepted=true was recorded with reference_parity.blocker_ids: ${report.reference_parity.blocker_ids.join(", ")}.`,
      )
    }
    if (report.accepted && rawReferenceComparisonRefs.length > 0) {
      const validEvidence: Array<{ regionID?: string; stateID?: string; viewportID: string }> = []
      for (const locator of rawReferenceComparisonRefs) {
        try {
          const evidence = await assertVisualQaEvidence({
            taskID: context.taskID,
            type: "reference_comparison",
            locator,
            requirePassed: true,
          })
          if (evidence) validEvidence.push(evidence)
        } catch (cause) {
          const detail = cause instanceof Error ? cause.message : String(cause)
          blockers.push(
            `recorded reference comparison locator ${formatVisualQaArtifactLocator(locator)} is invalid: ${detail}`,
          )
        }
      }
      if (validEvidence.length === 0) {
        blockers.push(
          "no recorded reference comparison locator resolved to readable passed reference-comparison evidence.",
        )
      }
      for (const key of requiredRegionKeys) {
        const parsed = parseVisualQaReferenceRegionKey(key)
        if ("issue" in parsed) {
          blockers.push(parsed.issue)
          continue
        }
        const matched = validEvidence.some(
          (evidence) => evidence.regionID === parsed.regionID && evidence.viewportID === parsed.viewportID && evidence.stateID === parsed.stateID,
        )
        if (!matched) {
          blockers.push(
            `recorded review lacks readable passed reference-comparison evidence for ${key}.`,
          )
        }
      }
    }
    if (!report.accepted && report.reference_parity.blocker_ids.length > 0) {
      const blockerIDs = new Set(report.production_blockers.map((blocker) => blocker.id))
      const unknown = report.reference_parity.blocker_ids.filter((id) => !blockerIDs.has(id))
      if (unknown.length > 0) {
        blockers.push(`reference_parity.blocker_ids references unknown production blockers: ${unknown.join(", ")}.`)
      }
    }
  }
  if (report.unresolved_code_module_problems.length > 0) {
    const blockerIDs = new Set(report.production_blockers.map((blocker) => blocker.id))
    const unknown = report.unresolved_code_module_problems.flatMap((problem) =>
      problem.blocker_ids.filter((id) => !blockerIDs.has(id)),
    )
    if (report.production_blockers.length === 0) {
      blockers.push("unresolved_code_module_problems were recorded without production_blockers.")
    }
    if (unknown.length > 0) {
      blockers.push(
        `unresolved_code_module_problems.blocker_ids references unknown production blockers: ${unknown.join(", ")}.`,
      )
    }
  }
  return { blockers, graphIssues }
}

function snapshotVisualQaReview(collector: VisualQaCollector): VisualReview {
  return VisualReviewSchema.parse({
    ...(collector.judgment
      ? {
          accepted: collector.judgment.accepted,
          summary: collector.judgment.summary,
        }
      : {}),
    check_items: collector.check_items,
    coverage: collector.coverage,
    findings: collector.findings,
    production_blockers: collector.production_blockers,
    unresolved_code_module_problems: collector.unresolved_code_module_problems,
    problem_dom_regions: collector.problem_dom_regions,
    evidence: collector.evidence,
    reference_parity: collector.reference_parity,
    open_questions: collector.open_questions,
    fact_check_items: collector.fact_check_items,
  })
}

const VisualQaProblemDomRegionMaterializerInput = z
  .object({
    taskID: z.string().min(1),
    projectRoot: z.string().min(1),
    projectID: z.string().min(1).optional(),
    referenceParityRequired: z.boolean().optional(),
    requiredReferenceRegions: z.array(z.string().min(1)).optional(),
  })
  .strict()

export function materializeVisualQaProblemDomRegionTool(
  raw: Record<string, unknown>,
  onRegion?: (row: VisualReview["problem_dom_regions"][number]) => "registered" | "overwritten",
) {
  const context = VisualQaProblemDomRegionMaterializerInput.parse(raw)
  return bindStageToolMaterializer(
    tool({
      description: "Register one DOM-localized visual problem region tied to registered check_ids and blocker_ids.",
      inputSchema: VisualQaProblemDomRegionSchema,
      execute: async (rawRegion) => {
        const parsed = VisualQaProblemDomRegionSchema.parse(rawRegion)
        const locatorIssues = await visualQaLocatorInputIssues({
          taskID: context.taskID,
          rows: pairedLocatorRows({
            label: `problem_dom_region "${parsed.id}"`,
            evidenceRefs: parsed.evidence_refs,
          }),
        })
        if (locatorIssues.length > 0) {
          return `Error: visual QA problem_dom_region evidence is invalid: ${locatorIssues.join("; ")}`
        }
        const annotation = await annotateVisualQaProblemDomRegion({
          taskID: context.taskID,
          projectRoot: context.projectRoot,
          projectID: context.projectID,
          region: { ...parsed, annotated_evidence_refs: [] },
        })
        if (annotation.error) {
          return `Error: ${annotation.error}${
            annotation.diagnostics.length > 0 ? ` Diagnostics: ${annotation.diagnostics.join("; ")}` : ""
          }`
        }
        const row = { ...parsed, annotated_evidence_refs: annotation.annotatedEvidenceRefs }
        const status = onRegion?.(row) ?? "registered"
        const parts: string[] = []
        if (row.annotated_evidence_refs.length > 0) {
          parts.push(
            `annotated_evidence_refs=${row.annotated_evidence_refs.map(formatVisualQaArtifactLocator).join(", ")}`,
          )
        }
        if (annotation.diagnostics.length > 0) {
          parts.push(`annotation_diagnostics=${annotation.diagnostics.join("; ")}`)
        }
        const suffix = parts.length > 0 ? `; ${parts.join("; ")}` : ""
        return `OK: visual QA problem_dom_region "${row.id}" ${status}${suffix}`
      },
    }),
    { id: "visual-qa.problem-dom-region", input: context },
  )
}

export function createVisualQaOutputTools(
  context: VisualQaOutputToolContext = {},
  onMaterialize?: (toolID: string) => void,
) {
  const collector = emptyCollector(context)
  const toolFactories = {
    register_visual_qa_check_item: () => tool({
      description:
        "Register one concrete Visual QA check item before reporting coverage, evidence, findings, blockers, DOM regions, unresolved code-module problems, or a current acceptance judgment. Initial check registration may leave evidence_refs empty; evidence support comes from registered evidence rows tied to the check ID or from registered evidence_refs on the item. Every review row must reference registered check item IDs.",
      inputSchema: VisualQaCheckItemSchema,
      execute: async (raw) => {
        const item = VisualQaCheckItemSchema.parse(raw)
        const locatorIssues = await visualQaLocatorInputIssues({
          taskID: context.taskID,
          rows: pairedLocatorRows({
            label: `check_item "${item.id}"`,
            sourceRefs: item.source_refs,
            evidenceRefs: item.evidence_refs,
          }),
        })
        if (locatorIssues.length > 0) {
          return `Error: visual QA check_item evidence is invalid: ${locatorIssues.join("; ")}`
        }
        const status = upsertByID(collector.check_items, item)
        return `OK: visual QA check_item "${item.id}" ${status} (${collector.check_items.length} total)`
      },
    }),
    register_visual_qa_coverage: () => tool({
      description: "Register one Visual QA coverage row tied to registered check_ids.",
      inputSchema: VisualQaCoverageSchema,
      execute: async (raw) => {
        const row = VisualQaCoverageSchema.parse(raw)
        const locatorIssues = await visualQaLocatorInputIssues({
          taskID: context.taskID,
          rows: pairedLocatorRows({
            label: `coverage "${row.region}"`,
            sourceRefs: row.source_refs,
            evidenceRefs: row.evidence_refs,
          }),
        })
        if (locatorIssues.length > 0) {
          return `Error: visual QA coverage evidence is invalid: ${locatorIssues.join("; ")}`
        }
        collector.coverage.push(row)
        return `OK: visual QA coverage "${row.region}" registered (${collector.coverage.length} total)`
      },
    }),
    register_visual_qa_evidence: () => tool({
      description:
        "Register one fresh Visual QA evidence item tied to registered check_ids. ref must be an exact artifact_read locator from the current Task catalog. Screenshot-bearing evidence must resolve to a matching Browser Preview envelope whose operation, status, resource roles, and resource digests are readable now.",
      inputSchema: VisualQaEvidenceSchema,
      execute: async (raw) => {
        const row = VisualQaEvidenceSchema.parse(raw)
        try {
          await assertVisualQaEvidence({
            taskID: context.taskID,
            type: row.type,
            viewport: row.viewport,
            locator: row.ref,
            requirePassed: false,
          })
        } catch (cause) {
          const detail = cause instanceof Error ? cause.message : String(cause)
          return `Error: visual QA evidence locator ${formatVisualQaArtifactLocator(row.ref)} is invalid: ${detail}`
        }
        collector.evidence.push(row)
        return `OK: visual QA evidence ${formatVisualQaArtifactLocator(row.ref)} registered (${collector.evidence.length} total)`
      },
    }),
    register_visual_qa_finding: () => tool({
      description: "Register one Visual QA finding tied to registered check_ids.",
      inputSchema: VisualQaFindingSchema,
      execute: async (raw) => {
        const row = VisualQaFindingSchema.parse(raw)
        const locatorIssues = await visualQaLocatorInputIssues({
          taskID: context.taskID,
          rows: pairedLocatorRows({
            label: `finding "${row.id}"`,
            sourceRefs: row.source_refs,
            evidenceRefs: row.evidence_refs,
          }),
        })
        if (locatorIssues.length > 0) {
          return `Error: visual QA finding evidence is invalid: ${locatorIssues.join("; ")}`
        }
        const status = upsertByID(collector.findings, row)
        return `OK: visual QA finding "${row.id}" ${status} (${collector.findings.length} total)`
      },
    }),
    register_visual_qa_production_blocker: () => tool({
      description:
        "Register one production blocker tied to registered failed or inconclusive check_ids. Do not register blockers without a concrete check item.",
      inputSchema: VisualQaProductionBlockerSchema,
      execute: async (raw) => {
        const row = VisualQaProductionBlockerSchema.parse(raw)
        const locatorIssues = await visualQaLocatorInputIssues({
          taskID: context.taskID,
          rows: pairedLocatorRows({
            label: `production_blocker "${row.id}"`,
            sourceRefs: row.source_refs,
            evidenceRefs: row.evidence_refs,
          }),
        })
        if (locatorIssues.length > 0) {
          return `Error: visual QA production_blocker evidence is invalid: ${locatorIssues.join("; ")}`
        }
        const status = upsertByID(collector.production_blockers, row)
        return `OK: visual QA production_blocker "${row.id}" ${status} (${collector.production_blockers.length} total)`
      },
    }),
    register_visual_qa_problem_dom_region: () =>
      context.taskID && context.projectRoot
        ? materializeVisualQaProblemDomRegionTool(
            { ...context, taskID: context.taskID, projectRoot: context.projectRoot },
            (row) => upsertByID(collector.problem_dom_regions, row),
          )
        : tool({
            description: "Register one DOM-localized visual problem region tied to registered check_ids and blocker_ids.",
            inputSchema: VisualQaProblemDomRegionSchema,
            execute: async () => "Error: visual QA problem DOM annotation requires taskID and projectRoot.",
          }),
    register_visual_qa_unresolved_code_module_problem: () => tool({
      description:
        "Register one unresolved code module problem tied to registered check_ids and production blocker IDs.",
      inputSchema: VisualQaUnresolvedCodeModuleProblemSchema,
      execute: async (raw) => {
        const row = VisualQaUnresolvedCodeModuleProblemSchema.parse(raw)
        const locatorIssues = await visualQaLocatorInputIssues({
          taskID: context.taskID,
          rows: pairedLocatorRows({
            label: `unresolved_code_module_problem "${row.id}"`,
            evidenceRefs: row.evidence_refs,
          }),
        })
        if (locatorIssues.length > 0) {
          return `Error: visual QA unresolved_code_module_problem evidence is invalid: ${locatorIssues.join("; ")}`
        }
        const status = upsertByID(collector.unresolved_code_module_problems, row)
        return `OK: visual QA unresolved_code_module_problem "${row.id}" ${status} (${collector.unresolved_code_module_problems.length} total)`
      },
    }),
    register_visual_qa_open_question: () => tool({
      description: "Register one open question that prevents stronger Visual QA certainty.",
      inputSchema: z.object({ question: z.string().min(1) }).strict(),
      execute: async ({ question }) => {
        collector.open_questions.push(question)
        return `OK: visual QA open question registered (${collector.open_questions.length} total)`
      },
    }),
    register_visual_qa_fact_check_item: () => factCheckRegistrationTool("visual QA", collector),
    set_visual_qa_reference_parity: () => tool({
      description:
        "Set the Visual QA reference parity summary after registering per-region check items. Required regions must also have check_items with matching reference_region_key.",
      inputSchema: VisualQaReferenceParitySchema,
      execute: async (raw) => {
        const parsed = VisualQaReferenceParitySchema.safeParse(raw)
        if (!parsed.success) {
          return `Error: visual QA reference_parity is invalid: ${parsed.error.message}`
        }
        const canonicalRequired = context.referenceParityRequired === true
        const authorityIssues = visualQaReferenceRegionAuthorityIssues(
          { reference_parity: parsed.data },
          canonicalRequired,
          context.requiredReferenceRegions ?? [],
        )
        if (authorityIssues.length > 0) {
          return `Error: visual QA reference_parity does not match canonical context: ${authorityIssues.join("; ")}`
        }
        for (const locator of parsed.data.reference_comparison_evidence_refs) {
          try {
            await assertVisualQaEvidence({
              taskID: context.taskID,
              type: "reference_comparison",
              locator,
              requirePassed: false,
            })
          } catch (cause) {
            const detail = cause instanceof Error ? cause.message : String(cause)
            return `Error: visual QA reference comparison locator ${formatVisualQaArtifactLocator(locator)} is invalid: ${detail}`
          }
        }
        collector.reference_parity = parsed.data
        return `OK: visual QA reference_parity set (required=${collector.reference_parity.required}, regions=${collector.reference_parity.required_regions.length})`
      },
    }),
    update_visual_qa_judgment: () => tool({
      description:
        "Record or revise the reviewer's current accepted judgment and concise summary. This is an optional reviewer fact, not a finalizer: registered checks, evidence, findings, blockers, and questions remain valid whether or not a judgment is recorded, and later registrations may refine the review.",
      inputSchema: z.object({ accepted: z.boolean(), summary: z.string().min(1) }).strict(),
      execute: async (judgment) => {
        const report = snapshotVisualQaReview({ ...collector, judgment })
        const { blockers, graphIssues } = await summarizeVisualReviewFeedback(report, context)
        collector.judgment = judgment
        // Permission recovery replays the two categories in the recorded tool receipt.
        const graphText = graphIssues.length > 0 ? ` Graph findings: ${graphIssues.join("; ")}` : ""
        const blockerText = blockers.length > 0 ? ` Findings: ${blockers.join("; ")}` : ""
        return `RECORDED: reviewer judgment updated (accepted=${judgment.accepted}).${graphText}${blockerText}`
      },
    }),
  }

  return {
    materializeExact: (toolID: string) => materializeExactTool(toolFactories, toolID, onMaterialize),
    getCollector: () => collector,
    async snapshotReview() {
      const review = snapshotVisualQaReview(collector)
      const { blockers } = await summarizeVisualReviewFeedback(review, context)
      return { review, completenessFindings: [...new Set(blockers)] }
    },
  }
}

function compactRecord(input: Record<string, string>, max = 320): string {
  return compactText(
    Object.entries(input)
      .map(([key, value]) => `${key}=${value}`)
      .join(", "),
    max,
  )
}

function compactText(input: string, max: number): string {
  const normalized = input.replace(/\s+/g, " ").trim()
  return normalized.length <= max ? normalized : `${normalized.slice(0, Math.max(0, max - 3)).trimEnd()}...`
}

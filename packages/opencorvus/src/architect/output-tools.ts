/**
 * Zod-validated tool calls for the Architect Agent.
 *
 * The Architect is the authoritative goal decomposer: it registers goals,
 * requirement-derived acceptance coverage, fidelity coverage, assembly ownership, and cross-goal contracts.
 * Every registration path writes an independently readable domain fact; the
 * orchestrator snapshots the collector after the physical agent turn ends.
 *
 * Small tool calls (~500 bytes each) avoid the streaming buffering that a
 * monolithic submit tool would trigger for TypeScript source inside `spec`
 * or long acceptance criteria.
 */
import { tool } from "ai"
import z from "zod"
import path from "path"
import fs from "fs"
import { isDeepStrictEqual } from "node:util"
import { Instance } from "@/project/instance"
import { GoalContractFieldsSchema } from "@/architect/goal-contract"
import { AssemblyOwnerEntrySchema, SourceCoverageEntrySchema, ReferenceCoverageEntrySchema } from "./fidelity"
import type { ArchitectContractRef } from "./contract-graph"
import { materializeExactTool } from "@/agent/exact-tool-factory"
import {
  registerContractToolInputSchema,
  ArchitectGoalContractFieldsSchema,
  ModifyGoalToolInputSchema,
  RemoveGoalToolInputSchema,
  type ManageGoalActionName,
  ManageGoalInputSchema,
  normalizedManageGoalActionInput,
  parseRegisterContractInput,
  registerContractValidationError,
  type ArchitectSelectedExistingGoals,
  type ArchitectCollector,
  toRegisteredGoal,
  forbiddenInternalRuntimeOwnedPaths,
  formatInternalRuntimeOwnedPathError,
  emptyCollector,
  collectorGoalByID,
  registeredContractIDs,
  unknownContractAuditContractIDs,
  formatGoalSnapshot,
} from "./output-contracts"
export { type RegisteredGoal, type ArchitectSelectedExistingGoals, type ArchitectCollector } from "./output-contracts"

// ---------------------------------------------------------------------------
// Tool factory
// ---------------------------------------------------------------------------

export function createArchitectOutputTools(input: {
  workDir?: string
  knownResearchEvidenceRefs?: string[]
  /**
   * Resolve prior Goals only from Artifact selections completed before the
   * current output-tool message. The callback is intentionally consumer-owned:
   * no unselected database current tip may affect the collector.
   */
  selectedExistingGoals?: (
    options: unknown,
    toolName: string,
  ) => ArchitectSelectedExistingGoals | undefined
  onToolMaterialized?: (toolID: string) => void
}) {
  let collector = emptyCollector()
  let selectedExistingGoalSourceKey: string | undefined
  let outputToolStarted = false
  const dir = input.workDir ?? Instance.directory
  const knownResearchEvidenceRefs =
    input.knownResearchEvidenceRefs !== undefined ? new Set(input.knownResearchEvidenceRefs) : undefined
  const registerContractInputSchema = registerContractToolInputSchema(input.knownResearchEvidenceRefs)

  const seedSelectedExistingGoals = (selected: ArchitectSelectedExistingGoals | undefined) => {
    if (!selected) return collector
    if (selectedExistingGoalSourceKey === selected.sourceKey) return collector
    if (
      selectedExistingGoalSourceKey !== undefined &&
      selectedExistingGoalSourceKey !== selected.sourceKey
    ) {
      throw new Error(
        `Architect collector prior changed from ${selectedExistingGoalSourceKey} to ${selected.sourceKey} within one Turn.`,
      )
    }
    const parsedGoals = selected.goals.map(toRegisteredGoal)
    const mergedGoals = [...collector.goals]
    const registeredGoalIDs = new Set(mergedGoals.map((goal) => goal.id))
    for (const goal of parsedGoals) {
      if (registeredGoalIDs.has(goal.id)) continue
      mergedGoals.push(goal)
      registeredGoalIDs.add(goal.id)
    }
    collector = { ...collector, goals: mergedGoals }
    selectedExistingGoalSourceKey = selected.sourceKey
    return collector
  }

  const synchronizeSelectedExistingGoals = (options: unknown, toolName: string) => {
    const selected = input.selectedExistingGoals?.(options, toolName)
    if (!outputToolStarted || selectedExistingGoalSourceKey !== undefined) {
      seedSelectedExistingGoals(selected)
    }
    outputToolStarted = true
    return collector
  }

  const toolFactories = {
    register_goal: () => tool({
      description:
        "Register a new Delivery Slice contract, or overwrite a prior registration with " +
        "the same id in this Architect turn. A Goal is a versioned delivery and acceptance subject, " +
        "not a worker, dispatch, worktree, or lifecycle owner. Its objective MUST be self-contained " +
        "enough for Task-level workflow consumers to cite the exact Slice revision. Every selected " +
        "workflow node still executes once for the Task. All " +
        "fields are schema-validated. Use an existing id only for the same logical goal already registered in this Turn; use a new id only for a genuinely new goal. " +
        "Persistence preserves existing G numbers and assigns new goals the " +
        "next unused G number.",
      inputSchema: ArchitectGoalContractFieldsSchema,
      execute: async (goal) => {
        const parsedGoal = toRegisteredGoal(goal)
        const internalRuntimePaths = forbiddenInternalRuntimeOwnedPaths(parsedGoal)
        if (internalRuntimePaths.length > 0) {
          return formatInternalRuntimeOwnedPathError(parsedGoal.id, internalRuntimePaths)
        }
        const warnings: string[] = []
        for (const p of parsedGoal.owned_paths) {
          try {
            const abs = path.resolve(dir, p)
            if (!fs.existsSync(abs) && !fs.existsSync(path.dirname(abs))) {
              warnings.push(p)
            }
          } catch {
            /* cross-platform path issues — skip */
          }
        }

        const existingIdx = collector.goals.findIndex((g) => g.id === parsedGoal.id)
        let msg: string
        if (existingIdx >= 0) {
          collector.goals[existingIdx] = parsedGoal
          msg = `OK: goal "${parsedGoal.id}" updated in-place (${collector.goals.length} total)`
        } else {
          collector.goals.push(parsedGoal)
          msg = `OK: goal "${parsedGoal.id}" registered (${collector.goals.length} total)`
        }
        // A newly registered/updated id cannot also be in the removal list.
        collector.removed_goals = collector.removed_goals.filter((removal) => removal.goal_id !== parsedGoal.id)
        if (warnings.length > 0) {
          msg += `\nWarning: paths without an existing parent directory: ${warnings.join(", ")}. Verify these are intentional.`
        }
        const forwardContractIDs = unknownContractAuditContractIDs(collector, parsedGoal.acceptance_specs)
        if (forwardContractIDs.length > 0) {
          msg += `\nNotice: contract_audit forward reference(s) pending registration: ${forwardContractIDs.join(", ")}. Register matching contract ids or leave the incomplete reference visible.`
        }
        return `${msg}\nCurrent: ${formatGoalSnapshot(parsedGoal)}`
      },
    }),

    modify_goal: () => tool({
      description:
        "Refine fields on an already-registered goal in this Architect Turn. Supply only the fields you want to change. Unknown " +
        "ids are rejected — use manage_goal action=register_goal if you intend a brand-new goal. " +
        "A modified Goal keeps its stable logical G number and records the next " +
        "immutable Delivery Slice revision V. Revision does not start or retry execution. Architect-visible acceptance scorer schema does not expose script_ref; use inline shell, llm_judge, prebuilt visual-feedback-verification, or contract_audit.",
      inputSchema: ModifyGoalToolInputSchema,
      execute: async ({ id, updates }) => {
        const idx = collector.goals.findIndex((g) => g.id === id)
        if (idx < 0) {
          return `Error: goal "${id}" not registered. Use manage_goal action=register_goal to add new goals.`
        }
        const prior = collector.goals[idx]
        const normalizedUpdates = Object.fromEntries(Object.entries(updates).filter(([, value]) => value !== undefined))
        const parsedNext = GoalContractFieldsSchema.safeParse({ ...prior, ...normalizedUpdates })
        if (!parsedNext.success) {
          const issueLines = parsedNext.error.issues.slice(0, 8).map((issue) => {
            const pathLabel = issue.path.length > 0 ? issue.path.join(".") : "(root)"
            return `- ${pathLabel}: ${issue.message}`
          })
          return [
            `Error: manage_goal action=modify_goal produced an invalid goal after merge; collector unchanged.`,
            ...issueLines,
          ].join("\n")
        }
        const next = parsedNext.data
        const internalRuntimePaths = forbiddenInternalRuntimeOwnedPaths(next)
        if (internalRuntimePaths.length > 0) {
          return formatInternalRuntimeOwnedPathError(id, internalRuntimePaths)
        }
        const changedFields = Object.keys(normalizedUpdates).filter(
          (key) =>
            !isDeepStrictEqual(
              (prior as unknown as Record<string, unknown>)[key],
              (next as unknown as Record<string, unknown>)[key],
            ),
        )
        if (changedFields.length === 0) {
          return `No changes: goal "${id}" already matches the registered updates.\nCurrent: ${formatGoalSnapshot(prior)}`
        }
        collector.goals[idx] = next
        const forwardContractIDs = unknownContractAuditContractIDs(collector, next.acceptance_specs)
        const contractNotice =
          forwardContractIDs.length > 0
            ? `\nNotice: contract_audit forward reference(s) pending registration: ${forwardContractIDs.join(", ")}. Register matching contract ids or leave the incomplete reference visible.`
            : ""
        return `OK: goal "${id}" fields updated (${changedFields.join(", ")})${contractNotice}\nCurrent: ${formatGoalSnapshot(next)}`
      },
    }),

    remove_goal: () => tool({
      description:
        "Remove a goal registered earlier in this Architect Turn when the assembled contract shows it is redundant or wrong. The goal " +
        "id and reason are recorded in the next immutable ContractGraph projection; prior Goal rows and evidence are never deleted. " +
        "Cascades to every dependent registration: fidelity coverage, assembly ownership, and cross-goal contracts " +
        "that mention it. Goal is the single source of " +
        "truth for these dependents — there is no orphan recovery path.",
      inputSchema: RemoveGoalToolInputSchema,
      execute: async ({ id, reason }) => {
        const idx = collector.goals.findIndex((g) => g.id === id)
        if (idx < 0) {
          return `Error: goal "${id}" not in collector — nothing to remove.`
        }
        collector.goals.splice(idx, 1)
        collector.removed_goals = [
          ...collector.removed_goals.filter((removal) => removal.goal_id !== id),
          { goal_id: id, reason },
        ]

        const cascade = {
          source_coverage_rows: 0,
          source_coverage_refs: 0,
          reference_coverage_rows: 0,
          reference_coverage_refs: 0,
          assembly_owners: 0,
          contracts: 0,
        }

        const sourceCoverageNext: ArchitectCollector["source_coverage"] = []
        for (const row of collector.source_coverage) {
          if (!row.goal_ids.includes(id)) {
            sourceCoverageNext.push(row)
            continue
          }
          const filtered = row.goal_ids.filter((goalID) => goalID !== id)
          cascade.source_coverage_refs++
          if (filtered.length === 0) {
            cascade.source_coverage_rows++
            continue
          }
          sourceCoverageNext.push({ ...row, goal_ids: filtered })
        }
        collector.source_coverage = sourceCoverageNext

        const referenceCoverageNext: ArchitectCollector["reference_coverage"] = []
        for (const row of collector.reference_coverage) {
          if (!row.goal_ids.includes(id)) {
            referenceCoverageNext.push(row)
            continue
          }
          const filtered = row.goal_ids.filter((goalID) => goalID !== id)
          cascade.reference_coverage_refs++
          if (filtered.length === 0) {
            cascade.reference_coverage_rows++
            continue
          }
          referenceCoverageNext.push({ ...row, goal_ids: filtered })
        }
        collector.reference_coverage = referenceCoverageNext

        const beforeAssemblyOwners = collector.assembly_owners.length
        collector.assembly_owners = collector.assembly_owners.filter((row) => row.goal_id !== id)
        cascade.assembly_owners = beforeAssemblyOwners - collector.assembly_owners.length

        const beforeContracts = collector.contract_graph.contracts.length
        collector.contract_graph.contracts = collector.contract_graph.contracts
          .map((contract) => ({
            ...contract,
            consumer_goal_ids: contract.consumer_goal_ids.filter((goalID) => goalID !== id),
          }))
          .filter((contract) => contract.producer_goal_id !== id)
        cascade.contracts = beforeContracts - collector.contract_graph.contracts.length

        const cascadeBits: string[] = []
        if (cascade.source_coverage_rows || cascade.source_coverage_refs) {
          cascadeBits.push(
            `${cascade.source_coverage_refs} source coverage ref(s) (${cascade.source_coverage_rows} row(s) dropped)`,
          )
        }
        if (cascade.reference_coverage_rows || cascade.reference_coverage_refs) {
          cascadeBits.push(
            `${cascade.reference_coverage_refs} reference coverage ref(s) (${cascade.reference_coverage_rows} row(s) dropped)`,
          )
        }
        if (cascade.assembly_owners) cascadeBits.push(`${cascade.assembly_owners} assembly owner row(s)`)
        if (cascade.contracts) cascadeBits.push(`${cascade.contracts} contract(s) dropped`)
        const cascadeMsg = cascadeBits.length > 0 ? ` Cascaded: ${cascadeBits.join(", ")}.` : ""
        return `OK: goal "${id}" removed. Reason: ${reason}. (${collector.goals.length} remaining)${cascadeMsg}`
      },
    }),

    register_source_coverage: () => tool({
      description:
        "Register which existing source files or modules are intentionally reused, modified, preserved, or replaced, and which goals own that work.",
      inputSchema: SourceCoverageEntrySchema,
      execute: async (input, options) => {
        synchronizeSelectedExistingGoals(options, "register_source_coverage")
        const parsed = SourceCoverageEntrySchema.parse(input)
        const existingIdx = collector.source_coverage.findIndex((row) => row.id === parsed.id)
        if (existingIdx >= 0) {
          collector.source_coverage[existingIdx] = parsed
          return `OK: source coverage "${parsed.id}" overwritten (${collector.source_coverage.length} total)`
        }
        collector.source_coverage.push(parsed)
        return `OK: source coverage "${parsed.id}" registered (${collector.source_coverage.length} total)`
      },
    }),

    register_reference_coverage: () => tool({
      description:
        "Register which authoritative reference surface, visual spec ids, and Frontend Design reference_regions each goal must restore when this evidence is already clear.",
      inputSchema: ReferenceCoverageEntrySchema,
      execute: async (input, options) => {
        synchronizeSelectedExistingGoals(options, "register_reference_coverage")
        const parsed = ReferenceCoverageEntrySchema.parse(input)
        const existingIdx = collector.reference_coverage.findIndex((row) => row.id === parsed.id)
        if (existingIdx >= 0) {
          collector.reference_coverage[existingIdx] = parsed
          return `OK: reference coverage "${parsed.id}" overwritten (${collector.reference_coverage.length} total)`
        }
        collector.reference_coverage.push(parsed)
        return `OK: reference coverage "${parsed.id}" registered (${collector.reference_coverage.length} total)`
      },
    }),

    register_assembly_owner: () => tool({
      description:
        "Register the single goal that owns final stitching for a shared user-visible or integration surface.",
      inputSchema: AssemblyOwnerEntrySchema,
      execute: async (input, options) => {
        synchronizeSelectedExistingGoals(options, "register_assembly_owner")
        const parsed = AssemblyOwnerEntrySchema.parse(input)
        const existingIdx = collector.assembly_owners.findIndex((row) => row.surface === parsed.surface)
        if (existingIdx >= 0) {
          collector.assembly_owners[existingIdx] = parsed
          return `OK: assembly owner "${parsed.surface}" overwritten (${collector.assembly_owners.length} total)`
        }
        collector.assembly_owners.push(parsed)
        return `OK: assembly owner "${parsed.surface}" registered (${collector.assembly_owners.length} total)`
      },
    }),

    register_contract: () => tool({
      description:
        "Register one Architect Contract Graph interface. producer_goal_id owns the interface and consumer_goal_ids name its consumers without creating execution order. Use type/function/enum with ir_json for typed contracts; use route/component/static_data/render_surface/behavior_inventory for non-IR surfaces. Use evidence_refs for exact ResearchEvidence IDs from completely read and selected artifacts.",
      inputSchema: registerContractInputSchema,
      execute: async (input, options) => {
        synchronizeSelectedExistingGoals(options, "register_contract")
        let contract: ArchitectContractRef
        try {
          contract = parseRegisterContractInput(input, registerContractInputSchema)
        } catch (error) {
          if (error instanceof z.ZodError) return registerContractValidationError(error)
          throw error
        }
        const byID = collectorGoalByID(collector)
        const unknownGoals = [contract.producer_goal_id, ...contract.consumer_goal_ids].filter(
          (goalID) => !byID.has(goalID),
        )
        if (unknownGoals.length > 0) {
          return `Error: contract "${contract.id}" references unknown goal id(s): ${[...new Set(unknownGoals)].join(", ")}. Register the goals first; collector unchanged.`
        }
        if (knownResearchEvidenceRefs && contract.evidence_refs.length > 0) {
          const unknownEvidenceRefs = contract.evidence_refs.filter((ref) => !knownResearchEvidenceRefs.has(ref))
          if (unknownEvidenceRefs.length > 0) {
            return `Error: contract "${contract.id}" evidence_refs contain unknown or stale research evidence ref(s): ${[...new Set(unknownEvidenceRefs)].join(", ")}; collector unchanged.`
          }
        }
        const existingIdx = collector.contract_graph.contracts.findIndex((row) => row.id === contract.id)
        if (existingIdx >= 0) {
          collector.contract_graph.contracts[existingIdx] = contract
          return `OK: contract "${contract.id}" overwritten (${collector.contract_graph.contracts.length} contracts total)\nRegistered contract ids: ${[...registeredContractIDs(collector)].join(", ")}`
        }
        collector.contract_graph.contracts.push(contract)
        return `OK: contract "${contract.id}" registered (${collector.contract_graph.contracts.length} contracts total)\nRegistered contract ids: ${[...registeredContractIDs(collector)].join(", ")}`
      },
    }),

  }

  const materializeManageGoalTool = () => tool({
    description:
      "Single Architect goal mutation tool. Use action=register_goal, action=modify_goal, or action=remove_goal. " +
      "This replaces separate visible goal tools while preserving exact action-specific schemas and collector semantics.",
    inputSchema: ManageGoalInputSchema,
    execute: async (input, options) => {
      synchronizeSelectedExistingGoals(options, "manage_goal")
      const parsed = ManageGoalInputSchema.parse(input) as { action: ManageGoalActionName } & Record<string, unknown>
      const { action } = parsed
      const actionInput = normalizedManageGoalActionInput(parsed)
      const actionTool = materializeExactTool(toolFactories, action, input.onToolMaterialized)
      if (!actionTool?.execute) {
        throw new Error(`manage_goal action ${action} is not backed by an internal Architect goal action`)
      }
      return await actionTool.execute(actionInput as never, options as never)
    },
  })

  const visibleToolFactories = {
    manage_goal: materializeManageGoalTool,
    view_architect_draft: () => tool({
      description:
        "Read the exact current Architect collector facts without validating, finalizing, routing, or changing them.",
      inputSchema: z.object({}).strict(),
      execute: async (_input, options) => {
        synchronizeSelectedExistingGoals(options, "view_architect_draft")
        return JSON.stringify({
          goals: collector.goals,
          source_coverage: collector.source_coverage,
          reference_coverage: collector.reference_coverage,
          assembly_owners: collector.assembly_owners,
          contracts: collector.contract_graph.contracts,
          removals: collector.removed_goals,
        })
      },
    }),
    register_source_coverage: () => materializeExactTool(toolFactories, "register_source_coverage")!,
    register_reference_coverage: () => materializeExactTool(toolFactories, "register_reference_coverage")!,
    register_assembly_owner: () => materializeExactTool(toolFactories, "register_assembly_owner")!,
    register_contract: () => materializeExactTool(toolFactories, "register_contract")!,
  }

  return {
    materializeExact: (toolID: string) =>
      materializeExactTool(visibleToolFactories, toolID, input.onToolMaterialized),
    /** Reset the collector between retry attempts. */
    reset() {
      collector = emptyCollector()
      selectedExistingGoalSourceKey = undefined
      outputToolStarted = false
      return collector
    },
    selectedExistingGoalSourceKey() {
      return selectedExistingGoalSourceKey
    },
    getCollector() {
      return collector
    },
    snapshot() {
      return collector
    },
  }
}

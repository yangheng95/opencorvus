/**
 * Structured output tools for the Requirements Agent.
 *
 * Requirements is narrow: it parses the user input into REQ-N requirements
 * and records foundational technical decisions (runtime / framework / test
 * strategy). Goals, acceptance specs, acceptance-source mappings, source/reference
 * coverage, and cross-goal contracts are produced by the Architect — not
 * here.
 *
 * Each tool call is small (~500 bytes). Zod schema validation at the wire
 * enforces required fields, enums, and min lengths.
 */
import { tool } from "ai"
import z from "zod"
import {
  RequirementCoverageDeclarationSchema,
  RequirementSchema,
  RequirementsDecisionSchema,
  type ParsedRequirement,
  type RequirementCoverageDeclaration,
  type RequirementsDecision,
} from "./types"
import { bindStageToolMaterializer } from "@/agent/stage-tool-materializer"
import { createDecisionLog } from "@/decision-log/index"

// ---------------------------------------------------------------------------
// Collector — accumulates registered items across tool calls
// ---------------------------------------------------------------------------

export interface RequirementsCollector {
  requirements: RegisteredRequirement[]
  decisions: RegisteredDecision[]
  finalization?: RequirementCoverageDeclaration
}

type RegisteredRequirement = ParsedRequirement
export type RegisteredDecision = RequirementsDecision

export interface RequirementsOutputToolOptions {
  taskID: string
  decisionPhase?: string
}

export function materializeRequirementsRegisterDecisionTool(
  raw: Record<string, unknown>,
  hooks?:
    | ((decision: RegisteredDecision & { id: string }) => void)
    | {
        onDecision?: (decision: RegisteredDecision & { id: string }) => void
        assertMutable?: () => string | undefined
      },
) {
  const input = z
    .object({ taskID: z.string().min(1), decisionPhase: z.string().min(1) })
    .strict()
    .parse(raw)
  const onDecision = typeof hooks === "function" ? hooks : hooks?.onDecision
  const assertMutable = typeof hooks === "function" ? undefined : hooks?.assertMutable
  const decisionLog = createDecisionLog(input.taskID)
  return bindStageToolMaterializer(
    tool({
      description: "Register a foundational technical or scope-calibration decision in the Task Decision Log.",
      inputSchema: DecisionRegistrationSchema,
      execute: async ({ key, value, reason }, execOptions) => {
        const immutableError = assertMutable?.()
        if (immutableError) return immutableError
        const toolCallID =
          typeof execOptions?.toolCallId === "string" && execOptions.toolCallId.trim().length > 0
            ? execOptions.toolCallId.trim()
            : undefined
        const stored = decisionLog.append({
          phase: input.decisionPhase,
          key,
          value,
          reason,
          ...(toolCallID ? { occurrenceKey: `requirements:${input.decisionPhase}:${toolCallID}` } : {}),
        })
        onDecision?.({ id: stored.id, key: stored.key, value: stored.value, reason: stored.reason })
        return `OK: decision "${stored.key}=${stored.value}" registered`
      },
    }),
    { id: "requirements.register-decision", input },
  )
}

export const RequirementRegistrationSchema = z
  .object({
    id: RequirementSchema.shape.id.describe("Requirement ID in REQ-N format, e.g. REQ-1"),
    type: RequirementSchema.shape.type.describe("explicit = directly stated, implicit = logically required"),
    description: RequirementSchema.shape.description.describe("What the requirement asks for"),
    acceptance: RequirementSchema.shape.acceptance.describe("One observable success condition for this REQ-N"),
    non_goals: RequirementSchema.shape.non_goals.describe("One nearby behavior this REQ-N does not cover"),
    evidence_refs: RequirementSchema.shape.evidence_refs
      .default([])
      .describe(
        "Exact Task Artifact locators that support this requirement. Include only locators this Requirements Agent discovered with artifact_search, read completely with artifact_read, and declared with artifact_select. Empty when the requirement does not depend on another durable Artifact.",
      ),
  })
  .strict()

const DecisionRegistrationSchema = z
  .object({
    key: RequirementsDecisionSchema.shape.key.describe(
      "Decision key, e.g. runtime, backend_framework, test_framework, user_workflows, visual_surfaces",
    ),
    value: RequirementsDecisionSchema.shape.value.describe(
      "Decision value, e.g. Bun, Hono, bun:test, or a concise comma/semicolon-separated inventory",
    ),
    reason: RequirementsDecisionSchema.shape.reason.describe("Why this decision was made (based on codebase evidence)"),
  })
  .strict()

function emptyCollector(): RequirementsCollector {
  return {
    requirements: [],
    decisions: [],
  }
}

// ---------------------------------------------------------------------------
// Tool factory
// ---------------------------------------------------------------------------

export function createRequirementsOutputToolFactory(options: RequirementsOutputToolOptions) {
  const taskID = z.string().trim().min(1).parse(options.taskID)
  let collector = emptyCollector()
  let recordedDecisionIDs = new Set<string>()
  const finalizedMutationError = () =>
    collector.finalization
      ? "Error: Requirements coverage was already finalized for this Turn; collector and Decision Log are immutable after finalization."
      : undefined
  const materializeExact = (toolID: string) => {
    if (toolID === "register_requirement")
      return tool({
        description: "Register a parsed requirement from user input. Call once per requirement.",
        inputSchema: RequirementRegistrationSchema,
        execute: async ({
          id,
          type,
          description,
          acceptance,
          non_goals,
          evidence_refs = [],
        }: z.infer<typeof RequirementRegistrationSchema>) => {
          const immutableError = finalizedMutationError()
          if (immutableError) return immutableError
          if (collector.requirements.some((r) => r.id === id)) return `Error: ${id} already registered`
          collector.requirements.push({ id, type, description, acceptance, non_goals, evidence_refs })
          return `OK: ${id} registered (${collector.requirements.length} total)`
        },
      })
    if (toolID === "register_decision") {
      return materializeRequirementsRegisterDecisionTool(
        { taskID, decisionPhase: options.decisionPhase ?? "requirements" },
        {
          assertMutable: finalizedMutationError,
          onDecision(decision) {
            if (recordedDecisionIDs.has(decision.id)) return
            recordedDecisionIDs.add(decision.id)
            collector.decisions.push({ key: decision.key, value: decision.value, reason: decision.reason })
          },
        },
      )
    }
    if (toolID === "finalize_requirements")
      return tool({
        description:
          "Finalize the typed Requirements coverage declaration exactly once after registering every requirement and decision. " +
          "This seals the current turn's records. The adapter publishes the RequirementSet when this turn ends, " +
          "so only downstream turns can look up its identity and verify the published record. " +
          "Bind the current request SHA-256, exact registered REQ-N identities, exact selected source Artifact locators, and every unresolved item. " +
          "Declare complete only when no unresolved requirement-definition coverage remains. " +
          "This does not accept the delivered product: preserve future implementation, browser, screenshot and external verification obligations in requirements and decisions with their owners and observation methods. Pending downstream evidence alone is not unresolved requirement coverage.",
        inputSchema: RequirementCoverageDeclarationSchema,
        execute: async (raw) => {
          if (collector.finalization) return "Error: Requirements coverage was already finalized for this Turn"
          collector.finalization = RequirementCoverageDeclarationSchema.parse(raw)
          return `OK: Requirements coverage declared ${collector.finalization.status}`
        },
      })
  }

  return {
    materializeExact,
    /** Reset collector between retry attempts. */
    reset() {
      collector = emptyCollector()
      recordedDecisionIDs = new Set<string>()
      return collector
    },
    /** Get current collector reference. */
    getCollector() {
      return collector
    },
  }
}

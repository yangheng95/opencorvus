/**
 * Canonical Zod schema for GoalContractFields.
 *
 * Single source of truth for Goal-contract constraints. Projected planning
 * capabilities and operator tools both submit through this boundary.
 */
import { z } from "zod"
import { AcceptanceSpecSchema } from "@/acceptance/types"

const GOAL_KINDS = ["bootstrap", "feature", "verification", "integration", "system"] as const

const GOAL_PRIORITIES = ["blocking", "advisory"] as const

const NonBlankGoalIDSchema = z
  .string()
  .min(1)
  .refine((value) => value.trim().length > 0, "Goal ID must contain non-whitespace characters")
  .describe("Unique goal ID, e.g. goal_bootstrap, goal_api, goal_ui")

const NonBlankGoalTitleSchema = z
  .string()
  .min(1)
  .refine((value) => value.trim().length > 0, "Goal title must contain non-whitespace characters")
  .describe("Short human-readable goal title")

const GoalObjectiveSchema = z
  .string()
  .min(50)
  .refine((value) => value.trim().length >= 50, "Goal objective must contain at least 50 non-whitespace characters")

const NonBlankOwnedPathSchema = z
  .string()
  .min(1)
  .refine((value) => value.trim().length > 0, "Owned path must contain non-whitespace characters")

/**
 * Core fields consumed by any capability that creates a durable Goal. Goal
 * updates use a partial version (`GoalContractUpdateSchema`) further down.
 */
export const GoalContractFieldsSchema = z
  .object({
    id: NonBlankGoalIDSchema,
    title: NonBlankGoalTitleSchema,
    objective: GoalObjectiveSchema.describe(
      "Complete objective for this Goal: the outcome to produce, its Goal-specific constraints, " +
        "and the edge cases its selected projected capability must handle. Keep cross-Goal facts in " +
        "their canonical persisted contracts instead of copying another Goal's objective.",
    ),
    acceptance_specs: z
      .array(AcceptanceSpecSchema)
      .min(1)
      .describe(
        "Typed acceptance specs. At least one spec is required — a goal " +
          "without acceptance criteria cannot be evaluated.",
      ),
    owned_paths: z
      .array(NonBlankOwnedPathSchema)
      .min(1)
      .describe(
        "Primary responsibility paths for this Goal. These guide collaboration and review; " +
          "they are not a file sandbox. Persist only paths established by current project evidence.",
      ),
    priority: z.enum(GOAL_PRIORITIES).default("blocking"),
    kind: z.enum(GOAL_KINDS).default("feature"),
  })
  .strict()

export type GoalContractFieldsParsed = z.infer<typeof GoalContractFieldsSchema>

/** Persisted Goal kinds may be broader than those accepted for new registrations. */
export type GoalContractFields = Omit<GoalContractFieldsParsed, "kind"> & { kind: string }

export function normalizeGoalContractFields(input: z.input<typeof GoalContractFieldsSchema>): GoalContractFieldsParsed {
  return GoalContractFieldsSchema.parse(input)
}

/**
 * Schema for `modify_goal.updates` — every field optional, id excluded
 * (never re-keyed), and constraints still enforced on whichever fields are
 * supplied. Use `.parse()` to reject invalid updates.
 */
export const GoalContractUpdateSchema = z
  .object({
    title: NonBlankGoalTitleSchema.optional(),
    objective: GoalObjectiveSchema.describe("Complete objective for this Goal. Replaces the prior objective when present.").optional(),
    acceptance_specs: z
      .array(AcceptanceSpecSchema)
      .min(1)
      .describe("Typed acceptance specs. Replaces the prior acceptance spec list when present.")
      .optional(),
    owned_paths: z
      .array(NonBlankOwnedPathSchema)
      .min(1)
      .describe("Primary responsibility paths for this Goal. Replaces the prior path list when present.")
      .optional(),
    priority: z.enum(GOAL_PRIORITIES).describe("Goal priority.").optional(),
    kind: z.enum(GOAL_KINDS).describe("Goal kind.").optional(),
  })
  .strict()

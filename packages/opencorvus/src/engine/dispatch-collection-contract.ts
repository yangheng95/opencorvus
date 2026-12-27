import { DispatchOutcomeSchema } from "@/agent/dispatch-outcome"
import { ProjectedAgentWorkScopeSchema } from "@/agent/projected-agent-work-scope"
import { isModelReference } from "@/provider/model-ref"
import { ToolFailureCause } from "@/session/tool-failure-cause"
import { EvidenceLocatorInputListSchema } from "@opencorvus-ai/plugin/artifact-catalog"
import { minimatch } from "minimatch"
import z from "zod"
import { DispatchWorkflowSubjectSchema } from "./workflow-binding"

const MAX_DISPATCH_COLLECTION_SIZE = 8
const MAX_MEMBER_STEPS_CAP = 200

export const DispatchJoinModeSchema = z.enum(["all", "any"])
export type DispatchJoinMode = z.infer<typeof DispatchJoinModeSchema>

export const DispatchCollectionTeamMemberSchema = z
  .object({
    name: z
      .string()
      .min(1)
      .max(96)
      .describe(
        "Task-local member name owned by this team row; its array index identifies the aligned dispatch wrapper.",
      ),
    target: z.string().min(1).describe("Exact projected Agent target used by the aligned dispatch item."),
    responsibility: z.string().min(1).describe("One non-overlapping responsibility."),
    boundary: z.string().min(1).describe("Explicit owned facts, files, or effects and prohibited overlap."),
    expected_result: z.string().min(1).describe("Visible result and evidence duty expected from this member."),
    depends_on: z
      .array(z.string().min(1))
      .describe(
        "Optional predecessor names describing intended coordination; the scheduler decides real readiness from evidence. The Host does not execute this dependency description.",
      ),
    owned_paths: z
      .array(z.string().trim().min(1))
      .max(64)
      .optional()
      .describe(
        "Optional workspace file/directory paths or globs owned by this member. Declare explicitly for write members so parallel ownership overlaps are surfaced before edits collide.",
      ),
    model: z
      .string()
      .refine(isModelReference, {
        message: 'Model must be in the format "provider/model".',
      })
      .optional()
      .describe(
        'Optional per-member model override in "provider/model" format (e.g. faster model for broad scouting, stronger model for deep architecture/review). Must reference a configured model.',
      ),
    max_steps: z
      .number()
      .int()
      .min(1)
      .max(MAX_MEMBER_STEPS_CAP)
      .optional()
      .describe(
        "Optional per-member upper bound on execution steps (1..200) to bound effort for focused scouting, checks, or bounded implementation.",
      ),
  })
  .strict()

export type DispatchCollectionTeamMember = z.infer<typeof DispatchCollectionTeamMemberSchema>

const acceptanceRepairSelectionShape = {
  acceptance_gap_id: z.string().min(1).optional(),
  criterion_ids: z.array(z.string().min(1)).min(1).max(64).optional(),
}

function validateAcceptanceRepairSelection(
  turn: { acceptance_gap_id?: string; criterion_ids?: string[] },
  context: z.RefinementCtx,
) {
  if ((turn.acceptance_gap_id === undefined) !== (turn.criterion_ids === undefined)) {
    context.addIssue({
      code: "custom",
      path: [turn.acceptance_gap_id === undefined ? "acceptance_gap_id" : "criterion_ids"],
      message: "acceptance gap and criteria must be supplied together",
    })
  }
}

const DispatchCollectionContinuationTurnSchema = z
  .object({
    kind: z.literal("continuation"),
    authority: z.discriminatedUnion("kind", [
      z.object({ kind: z.literal("coordination_action"), coordination_action_id: z.string().min(1) }).strict(),
      z.object({ kind: z.literal("prior_dispatch"), continuation_dispatch_id: z.string().min(1) }).strict(),
    ]),
    guidance: z.string().trim().min(1),
    input: z.record(z.string(), z.unknown()).optional(),
    evidence_locators: EvidenceLocatorInputListSchema.default([]),
    ...acceptanceRepairSelectionShape,
  })
  .strict()
  .superRefine(validateAcceptanceRepairSelection)

export const PersistedDispatchCollectionMemberInputSchema = z
  .object({
    dispatch: z
      .object({
        target: z.string().min(1),
        work_scope: ProjectedAgentWorkScopeSchema,
        turn: z.discriminatedUnion("kind", [
          z
            .object({
              kind: z.literal("initial"),
              workflow_subject: DispatchWorkflowSubjectSchema.optional(),
              use_worktree: z.boolean(),
              input: z.record(z.string(), z.unknown()),
              ...acceptanceRepairSelectionShape,
            })
            .strict()
            .superRefine(validateAcceptanceRepairSelection),
          DispatchCollectionContinuationTurnSchema,
        ]),
      })
      .strict(),
  })
  .strict()

export function createDispatchAgentsInputSchema(childInputSchema: z.ZodType) {
  return z
    .object({
      join_mode: DispatchJoinModeSchema.optional().describe(
        'Frontier wake synchronization mode. "all" (default) waits for every member in this frontier to settle before waking the Orchestrator; "any" wakes the Orchestrator incrementally as each member settles (ideal for streaming pipelines, competing hypotheses, or fast-fail replanning).',
      ),
      team: z
        .array(DispatchCollectionTeamMemberSchema)
        .min(1)
        .max(MAX_DISPATCH_COLLECTION_SIZE)
        .describe("Visible structured description of the exact members in this frontier, aligned with dispatches."),
      dispatches: z
        .array(childInputSchema)
        .min(1)
        .max(MAX_DISPATCH_COLLECTION_SIZE)
        .describe(
          "The complete dependency-ready frontier. Each item has exactly one outer field: { dispatch: ... }. " +
            "team[index] owns the member name and responsibility; dispatches[index] owns only that member's dispatch envelope. " +
            "Include every currently independent member once; keep dependent or conflicting work for a later frontier.",
        ),
    })
    .strict()
    .superRefine((input, context) => {
      const dispatches = input.dispatches as z.output<typeof PersistedDispatchCollectionMemberInputSchema>[]
      if (input.team.length !== input.dispatches.length) {
        context.addIssue({
          code: "custom",
          path: ["team"],
          message: "team and dispatches must describe the same frontier size",
        })
        return
      }
      const names = new Set<string>()
      input.team.forEach((member, index) => {
        if (names.has(member.name)) {
          context.addIssue({ code: "custom", path: ["team", index, "name"], message: "member names must be unique" })
        }
        names.add(member.name)
        if (member.depends_on.includes(member.name)) {
          context.addIssue({
            code: "custom",
            path: ["team", index, "depends_on"],
            message: `member ${member.name} cannot depend on itself`,
          })
        }
        if (member.target !== dispatches[index]?.dispatch.target) {
          context.addIssue({
            code: "custom",
            path: ["team", index, "target"],
            message: "member target must equal the aligned dispatch target",
          })
        }
      })
    })
}

export interface OwnedPathOverlap {
  memberA: string
  targetA: string
  pathA: string
  memberB: string
  targetB: string
  pathB: string
}

export interface DynamicTeamMemberCharter {
  readonly member: DispatchCollectionTeamMember
  readonly roster: readonly DispatchCollectionTeamMember[]
  readonly joinMode: DispatchJoinMode
  readonly ownershipOverlaps: readonly OwnedPathOverlap[]
}

export function renderTeamCharterPrompt(
  charter: DynamicTeamMemberCharter,
  options?: { hasTeamCollab?: boolean },
): string {
  const { member, roster, joinMode, ownershipOverlaps } = charter
  const lines: string[] = [
    "## Team Charter & Active Roster",
    `- Member name: ${member.name}`,
    `- Projected capability: ${member.target}`,
    `- Responsibility: ${member.responsibility}`,
    `- Boundary: ${member.boundary}`,
    `- Expected result: ${member.expected_result}`,
    `- Frontier join mode: ${joinMode}`,
  ]
  if (member.owned_paths && member.owned_paths.length > 0) {
    lines.push(`- Declared owned_paths: ${member.owned_paths.join(", ")}`)
  }
  if (member.depends_on.length > 0) {
    lines.push(`- Predecessors (depends_on): ${member.depends_on.join(", ")}`)
  }
  if (member.max_steps !== undefined) {
    lines.push(`- Step budget: at most ${member.max_steps} steps`)
  }

  const peers = roster.filter((candidate) => candidate.name !== member.name)
  if (peers.length > 0) {
    lines.push("", "### Active Teammates in This Frontier")
    for (const peer of peers) {
      const owned = peer.owned_paths?.length ? ` | owned_paths: ${peer.owned_paths.join(", ")}` : ""
      lines.push(`- **${peer.name}** (${peer.target}): ${peer.responsibility} | boundary: ${peer.boundary}${owned}`)
    }
  }

  const relevantOverlaps = ownershipOverlaps.filter(
    (item) => item.memberA === member.name || item.memberB === member.name,
  )
  if (relevantOverlaps.length > 0) {
    lines.push("", "### Ownership Overlap Warning")
    for (const overlap of relevantOverlaps) {
      lines.push(
        `- Potential write overlap between ${overlap.memberA} (${overlap.pathA}) and ${overlap.memberB} (${overlap.pathB}). Coordinate before editing shared files.`,
      )
    }
  }

  if (options?.hasTeamCollab) {
    lines.push(
      "",
      "Use `team_collab` (`roster`, `read_messages`, `send_message`, `claim_item`, `update_item`) to coordinate directly with teammates and update shared board work items.",
    )
  }
  return lines.join("\n")
}

const GLOB_META_RE = /[*?[\]{}!+@]/

function normalizeOwnedPath(raw: string): string {
  let value = raw.trim().replace(/\\/g, "/")
  while (value.startsWith("./")) value = value.slice(2)
  while (value.length > 1 && value.endsWith("/")) value = value.slice(0, -1)
  return value || "."
}

function hasGlobMeta(value: string): boolean {
  return GLOB_META_RE.test(value)
}

function staticOwnedPathRoot(pattern: string): string {
  const segments = pattern.split("/")
  const prefix: string[] = []
  for (const segment of segments) {
    if (!segment || hasGlobMeta(segment)) break
    prefix.push(segment)
  }
  return prefix.length > 0 ? prefix.join("/") : "."
}

function literalAncestryOverlaps(left: string, right: string): boolean {
  if (left === right || left === "." || right === ".") return true
  return left.startsWith(`${right}/`) || right.startsWith(`${left}/`)
}

function trailingLiteralExtension(pattern: string): string | undefined {
  const base = pattern.split("/").at(-1) ?? ""
  const dot = base.lastIndexOf(".")
  if (dot <= 0 || dot === base.length - 1) return undefined
  const ext = base.slice(dot)
  return hasGlobMeta(ext) ? undefined : ext.toLowerCase()
}

function globOverlapsLiteral(pattern: string, literal: string): boolean {
  const segments = literal.split("/")
  for (let count = segments.length; count > 0; count--) {
    if (minimatch(segments.slice(0, count).join("/"), pattern, { dot: true })) return true
  }
  // A literal ancestor can own matches below it. Treat a named file with
  // a known extension as a leaf, so e.g. *.ts and notes.md stay disjoint.
  const root = staticOwnedPathRoot(pattern)
  if (root === literal || root.startsWith(`${literal}/`)) return true
  if (trailingLiteralExtension(literal)) return false
  return minimatch(literal + "/", pattern, { dot: true, partial: true })
}

function ownedPathsOverlap(leftRaw: string, rightRaw: string): boolean {
  const left = normalizeOwnedPath(leftRaw)
  const right = normalizeOwnedPath(rightRaw)
  if (left === right || left === "." || right === "." || left === "*" || right === "*" || left === "**" || right === "**") {
    return true
  }
  const leftGlob = hasGlobMeta(left)
  const rightGlob = hasGlobMeta(right)
  if (!leftGlob && !rightGlob) return literalAncestryOverlaps(left, right)
  if (leftGlob && !rightGlob) return globOverlapsLiteral(left, right)
  if (!leftGlob && rightGlob) return globOverlapsLiteral(right, left)
  if (!literalAncestryOverlaps(staticOwnedPathRoot(left), staticOwnedPathRoot(right))) return false
  const leftExt = trailingLiteralExtension(left)
  const rightExt = trailingLiteralExtension(right)
  if (leftExt && rightExt && leftExt !== rightExt) return false
  return true
}

export function detectOwnedPathOverlaps(
  members: readonly {
    name: string
    target: string
    ownedPaths?: readonly string[]
    writable: boolean
  }[],
): OwnedPathOverlap[] {
  const overlaps: OwnedPathOverlap[] = []
  for (let i = 0; i < members.length; i += 1) {
    const left = members[i]!
    if (!left.writable || !left.ownedPaths?.length) continue
    for (let j = i + 1; j < members.length; j += 1) {
      const right = members[j]!
      if (!right.writable || !right.ownedPaths?.length) continue
      for (const pathA of left.ownedPaths) {
        for (const pathB of right.ownedPaths) {
          if (ownedPathsOverlap(pathA, pathB)) {
            overlaps.push({
              memberA: left.name,
              targetA: left.target,
              pathA,
              memberB: right.name,
              targetB: right.target,
              pathB,
            })
          }
        }
      }
    }
  }
  return overlaps
}

export const PersistedDispatchAgentsInputSchema = createDispatchAgentsInputSchema(
  PersistedDispatchCollectionMemberInputSchema,
)

export const DispatchCollectionMemberResultSchema = z.discriminatedUnion("status", [
  z
    .object({
      member_index: z.number().int().min(0),
      name: z.string().min(1),
      target: z.string().min(1),
      status: z.literal("completed"),
      outcome: DispatchOutcomeSchema,
    })
    .strict(),
  z
    .object({
      member_index: z.number().int().min(0),
      name: z.string().min(1),
      target: z.string().min(1),
      status: z.literal("failed"),
      failure: ToolFailureCause,
    })
    .strict(),
])

export type DispatchCollectionMemberResult = z.infer<typeof DispatchCollectionMemberResultSchema>

const DispatchCollectionProgressSchema = z
  .object({
    version: z.literal(1),
    members: z.array(DispatchCollectionMemberResultSchema).max(MAX_DISPATCH_COLLECTION_SIZE),
  })
  .strict()
  .superRefine((progress, context) => {
    const seen = new Set<number>()
    for (const [index, member] of progress.members.entries()) {
      if (seen.has(member.member_index)) {
        context.addIssue({
          code: "custom",
          path: ["members", index, "member_index"],
          message: "settled collection member indexes must be unique",
        })
      }
      seen.add(member.member_index)
    }
  })

export function readDispatchCollectionProgress(metadata: unknown): DispatchCollectionMemberResult[] {
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) return []
  const value = (metadata as Record<string, unknown>).dispatch_collection
  if (value === undefined) return []
  return DispatchCollectionProgressSchema.parse(value).members
}

export function writeDispatchCollectionProgress(
  metadata: Record<string, unknown> | undefined,
  members: readonly DispatchCollectionMemberResult[],
): Record<string, unknown> {
  return {
    ...(metadata ?? {}),
    dispatch_collection: DispatchCollectionProgressSchema.parse({
      version: 1,
      members: [...members].sort((left, right) => left.member_index - right.member_index),
    }),
  }
}

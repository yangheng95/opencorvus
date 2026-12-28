import z from "zod"
import { tool as aiTool } from "ai"
import { Tool } from "./tool"
import { executionAuthorityFromTaskToolScope, resolveCoreProjectedTaskToolExecutionScope } from "./task-tool-execution-scope"
import { LIVE_OUTPUT_PREVIEW_BYTES } from "./live-metadata-sink"
import { Truncate } from "./truncation"
import { ContinuousGoalCreate, ContinuousGoalUpdate, CONTINUOUS_GOAL_TOOL_IDS } from "@/continuous-goal/schema"
import {
  createContinuousGoal,
  readContinuousGoal,
  updateContinuousGoal,
  goalOwnerForAgent,
} from "@/continuous-goal/store"

const descriptors = {
  create_continuous_goal: {
    parameters: ContinuousGoalCreate.omit({ requestID: true }),
    description:
      "Create an ongoing goal only on explicit request. Set only user-specified budgets. Turn limits count automatic continuations, token limits include descendants. Accepted work can finish. Adds no permissions.",
  },
  get_continuous_goal: {
    parameters: z.object({}).strict(),
    description:
      "Read the owner's goal, revision, status and settled usage, or null.",
  },
  update_continuous_goal: {
    parameters: ContinuousGoalUpdate.omit({ requestID: true }),
    description:
      "Use the current goal ID and revision. Complete with evidence or block with an external dependency and unmet work without setting tokenBudget or turnBudget. Pause, resume or change limits only on explicit user request, never during an automatic goal-controller turn. Task and Mission completion are separate.",
  },
}

type GoalToolID = (typeof CONTINUOUS_GOAL_TOOL_IDS)[number]
function goalValue(id: GoalToolID, args: unknown, sessionID: string, requestID: unknown) {
  const owner = goalOwnerForAgent(sessionID)
  if (id === "get_continuous_goal") return readContinuousGoal(owner) ?? null
  if (typeof requestID !== "string" || !requestID) throw new Error("Goal mutation requires a persisted tool part ID.")
  if (id === "create_continuous_goal") {
    const input = descriptors.create_continuous_goal.parameters.parse(args)
    return createContinuousGoal(owner, { ...input, requestID }, sessionID)
  }
  const input = descriptors.update_continuous_goal.parameters.parse(args)
  return updateContinuousGoal(owner, { ...input, requestID }, sessionID, { originatingToolPartID: requestID })
}

function execute(id: GoalToolID, args: unknown, sessionID: string, requestID: unknown) {
  const result = goalValue(id, args, sessionID, requestID)
  const metadata = { continuousGoal: result }
  if (!result) return { title: id, metadata, output: "null" }
  return {
    title: id,
    metadata,
    ...Truncate.structuredOutput(result, recoverable => {
      const { objective, ...state } = result
      return {
        ...state,
        objective_preview: Truncate.headTailPreview(objective, { maxBytes: LIVE_OUTPUT_PREVIEW_BYTES, recoverable }),
      }
    }),
  }
}

export const ContinuousGoalTools = CONTINUOUS_GOAL_TOOL_IDS.map((id) =>
  Tool.define(id, {
    ...descriptors[id],
    async execute(args, ctx) {
      return execute(id, args, ctx.sessionID, ctx.extra?.toolPartID)
    },
  }),
)

export function createContinuousGoalAiTool(id: GoalToolID, trace: { taskID: string; sessionID: string }) {
  return aiTool({
    description: descriptors[id].description,
    inputSchema: descriptors[id].parameters as z.ZodType<Record<string, unknown>>,
    execute: async (args, options) => {
      const scope = await resolveCoreProjectedTaskToolExecutionScope({ options, toolName: id })
      if (scope.taskID !== trace.taskID || scope.sessionID !== trace.sessionID)
        throw new Error("Continuous goal invocation belongs to another Task or Session.")
      const result = execute(id, args, scope.sessionID, scope.toolPartID)
      const preview = await Truncate.modelResult(result, {
        sessionID: scope.sessionID,
        executionAuthority: executionAuthorityFromTaskToolScope(scope),
      }, scope.executionSurface)
      return { title: id, ...preview }
    },
  })
}

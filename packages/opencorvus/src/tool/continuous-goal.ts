import z from "zod"
import { tool as aiTool } from "ai"
import { Tool } from "./tool"
import { resolveCoreProjectedTaskToolExecutionScope } from "./task-tool-execution-scope"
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
      "Use the revision from get_continuous_goal. Complete with evidence or block with an external dependency and unmet work. Pause, resume or change limits only on explicit request. Task and Mission completion are separate.",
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
  return updateContinuousGoal(owner, { ...input, requestID }, sessionID)
}

function execute(id: GoalToolID, args: unknown, sessionID: string, requestID: unknown) {
  const result = goalValue(id, args, sessionID, requestID)
  return { title: id, metadata: { continuousGoal: result }, output: JSON.stringify(result) }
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
      return execute(id, args, scope.sessionID, scope.toolPartID)
    },
  })
}

import { Instance } from "@/project/instance"
import { listProjectTasks, projectGoalCounts, projectTaskActivityCounts } from "@/engine/store"
import { Tool } from "./tool"
import z from "zod"

const DESCRIPTION = `Analyze the current project. Use summary for activity counts or search for tasks by title, request, or activity.
Both use current unarchived tasks and exclude children of deleted Missions. Use goal_stats for current Delivery Slice priorities across tasks, including archived tasks.`

export const AnalyticsTool = Tool.define("analytics", {
  description: DESCRIPTION,
  parameters: z.discriminatedUnion("action", [
    z.object({
      action: z.literal("summary"),
    }),
    z.object({
      action: z.literal("search"),
      query: z.string().optional().describe("Text to search in task title or request"),
      status: z.enum(["running", "inactive"]).optional().describe("Filter by task activity status"),
      limit: z
        .number()
        .int()
        .positive()
        .default(20)
        .describe("Maximum number of matching task rows to return from the analytics search."),
    }),
    z.object({
      action: z.literal("goal_stats"),
    }),
  ]),
  async execute(args) {
    const projectID = Instance.project.id

    if (args.action === "summary") {
      return {
        title: "Project Analytics Summary",
        metadata: {},
        output: JSON.stringify(projectTaskActivityCounts(projectID), null, 2),
      }
    }

    if (args.action === "search") {
      const tasks = listProjectTasks(projectID, args)

      const results = tasks.map((t) => ({
        id: t.id,
        title: t.title,
        status: t.activity_status,
        priority: t.priority,
        created: new Date(t.time_created).toISOString(),
        updated: new Date(t.time_updated).toISOString(),
      }))

      return {
        title: `Found ${results.length} task(s)`,
        metadata: {},
        output: JSON.stringify(results, null, 2),
      }
    }

    return {
      title: "Goal Statistics",
      metadata: {},
      output: JSON.stringify(projectGoalCounts(projectID), null, 2),
    }
  },
})

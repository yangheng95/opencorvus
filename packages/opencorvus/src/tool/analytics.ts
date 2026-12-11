import { Instance } from "@/project/instance"
import { Database, eq } from "@/storage/db"
import { EngineTaskTable, EngineGoalTable } from "@/engine"
import { listProjectTasks, searchProjectTasks } from "@/engine/store"
import { Tool } from "./tool"
import z from "zod"

const DESCRIPTION = `Query orchestrator analytics for task history, activity summary, and goal statistics.

Actions:
- **summary**: Get aggregate statistics for the current project (total tasks, running tasks, inactive tasks).
- **search**: Search tasks by title/request text or activity status.
- **goal_stats**: Get current Delivery Slice contract statistics across all tasks.`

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
      const tasks = listProjectTasks(projectID, Number.MAX_SAFE_INTEGER)
      const total = tasks.length
      const running = tasks.filter((t) => t.activity_status === "running").length
      const inactive = total - running

      return {
        title: "Project Analytics Summary",
        metadata: {},
        output: JSON.stringify(
          {
            total_tasks: total,
            running,
            inactive,
          },
          null,
          2,
        ),
      }
    }

    if (args.action === "search") {
      const tasks = searchProjectTasks(projectID, {
        query: args.query,
        status: args.status,
        limit: args.limit,
      })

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

    if (args.action === "goal_stats") {
      const goals = Database.use((db) =>
        db
          .select()
          .from(EngineGoalTable)
          .innerJoin(EngineTaskTable, eq(EngineGoalTable.task_id, EngineTaskTable.id))
          .where(eq(EngineTaskTable.project_id, projectID))
          .all(),
      )
      const total = goals.length
      const blocking = goals.filter((g) => g.engine_goal.priority === "blocking").length
      const advisory = goals.filter((g) => g.engine_goal.priority === "advisory").length

      return {
        title: "Goal Statistics",
        metadata: {},
        output: JSON.stringify(
          {
            total_goals: total,
            blocking,
            advisory,
          },
          null,
          2,
        ),
      }
    }

    return { title: "Unknown action", metadata: {}, output: "Unknown analytics action" }
  },
})

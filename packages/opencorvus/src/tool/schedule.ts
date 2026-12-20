import z from "zod"
import { Tool } from "./tool"
import { LIVE_OUTPUT_PREVIEW_BYTES } from "./live-metadata-sink"
import { Truncate } from "./truncation"
import { Recurrence } from "@/scheduler/recurrence"
import { AutomationService, type AutomationDefinitionReceipt } from "@/scheduler/automation-service"
import { EventService } from "@/scheduler/event-service"
import { Instance } from "@/project/instance"
import { scheduledToolInputDigest, scheduledToolOccurrenceFromContext } from "@/scheduler/tool-occurrence"

const MatchSchema = z.record(z.string(), z.union([z.string(), z.number(), z.boolean()]))
const AutomationCreateFields = {
  action: z.literal("create"),
  name: z.string().min(1).describe("Short name for the automation"),
  recurrence: z
    .string()
    .min(1)
    .describe(
      "Anchored RFC 5545 recurrence, for example 'DTSTART;TZID=Asia/Singapore:20260727T090000\\nRRULE:FREQ=DAILY'",
    ),
  prompt: z.string().min(1).describe("The visible instruction to execute when triggered"),
  model: z
    .object({ providerID: z.string().min(1), modelID: z.string().min(1) })
    .optional()
    .describe("Optional provider and model override for each scheduled execution"),
  reasoningEffort: z.string().min(1).optional().describe("Optional model reasoning-effort override"),
  scope: z
    .enum(["session", "project", "global"])
    .default("session")
    .describe("Where the automation runs; session resumes this conversation"),
  projectIds: z
    .array(z.string().min(1))
    .optional()
    .describe("Exact project IDs for project scope; defaults to the current project"),
}
const AutomationUpdateFields = {
  action: z.literal("update"),
  automationId: z.string().describe("Exact Scheduled Automation ID returned by create or list"),
  expectedRevisionId: z.string().min(1).describe("Exact observed revisionId returned by create, list, or update"),
  name: z.string().min(1).optional(),
  recurrence: z.string().min(1).optional(),
  prompt: z.string().min(1).optional(),
  model: z
    .object({ providerID: z.string().min(1), modelID: z.string().min(1) })
    .nullable()
    .optional()
    .describe("Replacement provider and model override, or null to clear it"),
  reasoningEffort: z
    .string()
    .min(1)
    .nullable()
    .optional()
    .describe("Replacement reasoning-effort override, or null to clear it"),
  scope: z.enum(["session", "project", "global"]).optional().describe("Replacement execution scope"),
  projectIds: z.array(z.string().min(1)).optional().describe("Replacement project targets for project scope"),
}

const DESCRIPTION = `Create and manage Scheduled Automations from a user's scheduling request.

This tool and the left-dock Scheduled GUI are two interfaces over the same AutomationService records. Use this tool when a user asks in natural language to run something later or on a recurring schedule; do not redirect the user to the GUI.

Time actions use RFC 5545 recurrence rules:
- **create**: Create a Scheduled Automation. The default session scope resumes this exact conversation. Project scope opens one visible Chat per selected project. Global scope opens a visible global-inbox Chat.
- **list**: List all Scheduled Automations and their explicit targets.
- **update**: Change a Scheduled Automation's name, prompt, recurrence, model, reasoning effort, or target.
- **pause** / **resume**: Change whether a Scheduled Automation is eligible to run.
- **run**: Submit a Scheduled Automation for immediate execution. Track the returned fireId with history.
- **history**: List factual outcomes and visible Sessions for previous runs.
- **delete**: Permanently delete a Scheduled Automation.

For truncated lists and history, read full_output_path when available to inspect complete records.
For update, pause, resume and delete, send the exact observed revisionId as expectedRevisionId. If the definition changed, read it again before deciding a new change; never silently overwrite a conflict.

Interpret relative dates such as "today" in the user's local time zone, then send one anchored RFC 5545 recurrence with an explicit TZID or UTC DTSTART. For actions that require an automationId, call **list** first when the exact ID is not already present in visible tool results; never guess an ID. Do not implement a scheduling request with shell cron, background sleeps, or task records.

Event actions remain separate because they react to Bus events rather than time:
- **create_event**, **list_event**, **cancel_event** manage event-triggered jobs.`

const ScheduleCreateParameters = z.object({
  ...AutomationCreateFields,
  executionMode: z
    .enum(["local", "worktree"])
    .default("local")
    .describe("For project scope, run in each project directory or an isolated worktree"),
})
const ScheduleCreateEventParameters = z.object({
  action: z.literal("create_event"),
  name: z.string().describe("Short name for the event task"),
  eventType: z.string().describe("Bus event type wildcard (for example: 'command.*' or 'session.updated')"),
  prompt: z.string().describe("The instruction to execute when the event matches"),
  match: MatchSchema.optional().describe("Optional event property matcher, e.g. {'properties.name':'init'}"),
  oneShot: z.boolean().default(false).describe("Execute only once"),
  cooldownMs: z.number().int().min(0).optional().describe("Minimum ms between runs for this job"),
})

export const ScheduleToolParameters = z.union([
  ScheduleCreateParameters,
  z.object({ action: z.literal("list") }),
  z.object({
    ...AutomationUpdateFields,
    executionMode: z
      .enum(["local", "worktree"])
      .optional()
      .describe("Replacement project-directory or isolated-worktree execution mode"),
  }),
  z.object({
    action: z.enum(["pause", "resume", "delete"]),
    automationId: z.string().describe("Exact Scheduled Automation ID returned by create or list"),
    expectedRevisionId: z.string().min(1).describe("Exact observed revisionId returned by create, list, or update"),
  }),
  z.object({
    action: z.literal("run"),
    automationId: z.string().min(1),
  }),
  z.object({
    action: z.literal("history"),
    cursor: z.string().min(1).optional().describe("Last fireId of the previous history page"),
    limit: z.number().int().min(1).max(100).optional(),
    automationId: z.string().describe("Exact Scheduled Automation ID returned by create or list"),
  }),
  ScheduleCreateEventParameters,
  z.object({ action: z.literal("list_event") }),
  z.object({ action: z.literal("cancel_event"), jobId: z.string().describe("The event task ID") }),
]).superRefine((input, ctx) => {
  if (input.action !== "create" && input.action !== "update") return
  const issue = AutomationService.executionModeIssue(input)
  if (issue) ctx.addIssue(issue)
})

export function normalizeScheduleToolInputForDigest(input: Record<string, unknown>): Record<string, unknown> {
  if (input.action === "create") return ScheduleCreateParameters.parse(input)
  if (input.action === "create_event") return ScheduleCreateEventParameters.parse(input)
  return input
}

export function formatScheduleDefinitionResult(
  action: "create" | "update" | "pause" | "resume",
  automation: AutomationDefinitionReceipt,
) {
  if (action === "create")
    return result(`Scheduled: ${automation.name}`, {
      automationId: automation.id,
      revisionId: automation.revisionId,
      revision: automation.revision,
      name: automation.name,
      target: automation.target,
      executionMode: automation.executionMode,
      model: automation.model,
      reasoningEffort: automation.reasoningEffort,
      recurrence: automation.recurrence,
      description: Recurrence.describe(automation.recurrence),
      firstEligibleAt: automation.firstEligibleAt === null ? null : new Date(automation.firstEligibleAt).toISOString(),
    })
  return result(
    `${action === "update" ? "Updated" : action === "pause" ? "Paused" : "Resumed"}: ${automation.name}`,
    automation,
  )
}

export function formatScheduleDeletionResult(deleted: { id: string; name: string }) {
  return result(`Deleted: ${deleted.name}`, { deleted: true, automationId: deleted.id, name: deleted.name })
}

export function formatScheduleEventCreationResult(job: ReturnType<typeof EventService.definitionReceiptInTransaction>) {
  return result(`Event task created: ${job.name}`, {
    jobId: job.id,
    name: job.name,
    eventType: job.eventType,
    oneShot: job.oneShot,
    cooldownMs: job.cooldownMs,
    match: job.match,
  })
}

export function formatScheduleEventCancellationResult(deleted: { id: string; name: string }) {
  return result(`Cancelled event task: ${deleted.name}`, { cancelled: true, jobId: deleted.id, name: deleted.name })
}

export type ScheduleToolInput = z.infer<typeof ScheduleToolParameters>

export async function executeScheduleToolInput(
  params: ScheduleToolInput,
  ctx: {
    sessionID: string
    projectID: string
    signal?: AbortSignal
    occurrence: ReturnType<typeof scheduledToolOccurrenceFromContext>
  },
) {
    const projectID = ctx.projectID
    const occurrence = ctx.occurrence
    const causation = { occurrence, inputDigest: scheduledToolInputDigest("schedule", normalizeScheduleToolInputForDigest(params)) }

    switch (params.action) {
      case "create": {
        const target =
          params.scope === "session"
            ? ({ scope: "session", sessionId: ctx.sessionID } as const)
            : params.scope === "project"
              ? ({ scope: "project", projectIds: params.projectIds ?? [projectID] } as const)
              : ({ scope: "global" } as const)
        const automation = await AutomationService.createFromTool({
          name: params.name,
          target,
          recurrence: params.recurrence,
          prompt: params.prompt,
          executionMode: params.executionMode,
          model: params.model,
          reasoningEffort: params.reasoningEffort,
        },
        causation,
      )
      return formatScheduleDefinitionResult("create", automation)
    }
    case "list": {
      const automations = AutomationService.list()
      return collectionResult("scheduled automations", "automations", automations.map(({ targetSession: _targetSession, ...automation }) => ({
        ...automation,
        lastRun: automation.lastRun ? new Date(automation.lastRun).toISOString() : null,
        nextRun: automation.nextRun === null ? null : new Date(automation.nextRun).toISOString(),
      })))
    }
    case "update": {
      const target =
        params.scope === undefined
          ? undefined
          : params.scope === "session"
            ? ({ scope: "session", sessionId: ctx.sessionID } as const)
            : params.scope === "project"
              ? ({ scope: "project", projectIds: params.projectIds ?? [projectID] } as const)
              : ({ scope: "global" } as const)
      const automation = await AutomationService.updateFromTool(
        {
          id: params.automationId,
          expectedRevisionId: params.expectedRevisionId,
          name: params.name,
          target,
          recurrence: params.recurrence,
          prompt: params.prompt,
          executionMode: params.executionMode,
          model: params.model,
          reasoningEffort: params.reasoningEffort,
        }, causation)
        return formatScheduleDefinitionResult("update", automation)
      }
      case "pause":
      case "resume": {
        const status = params.action === "pause" ? "paused" : "active"
        const automation = await AutomationService.updateFromTool({
          id: params.automationId,
          expectedRevisionId: params.expectedRevisionId,
          status,
        }, causation)
        return formatScheduleDefinitionResult(params.action, automation)
      }
      case "run": {
        const run = await AutomationService.runNowFromTool(params.automationId, causation, ctx.signal)
        return result(`Automation run · ${run.state}`, run)
      }
      case "history": {
        const limit = params.limit ?? 50
        const fires = AutomationService.listFireHistory(params.automationId, { cursor: params.cursor, limit: limit + 1 })
        const rows = fires.slice(0, limit)
        return collectionResult("automation fires", "fires", rows, fires.length > limit ? rows.at(-1)?.fireId : undefined)
      }
      case "delete": {
        const deleted = AutomationService.removeFromTool(params.automationId, params.expectedRevisionId, causation)
        return formatScheduleDeletionResult(deleted)
      }
      case "create_event": {
        const cooldownMs = params.cooldownMs ?? 0
        const job = await EventService.createFromTool({
          projectId: projectID,
          name: params.name,
          eventType: params.eventType,
          prompt: params.prompt,
          match: params.match,
          oneShot: params.oneShot,
          cooldownMs,
        }, causation)
        return formatScheduleEventCreationResult(job)
      }
      case "list_event": {
        const jobs = EventService.list(projectID)
        return collectionResult("event tasks", "jobs", jobs.map((job) => ({
          ...job,
          lastRun: job.lastRun ? new Date(job.lastRun).toISOString() : null,
        })))
      }
      case "cancel_event": {
        const deleted = EventService.removeFromTool(params.jobId, projectID, causation)
        if (!deleted) return result("Not found", { error: `Event task ${params.jobId} not found` })
        return formatScheduleEventCancellationResult(deleted)
      }
    }
}

export const ScheduleTool = Tool.define("schedule", {
  description: DESCRIPTION,
  parameters: ScheduleToolParameters,
  async execute(params, ctx) {
    return executeScheduleToolInput(params, {
      sessionID: ctx.sessionID,
      projectID: Instance.project.id,
      signal: ctx.abort,
      occurrence: scheduledToolOccurrenceFromContext(ctx, "schedule"),
    })
  },
})

function collectionResult(label: string, collection: "automations" | "jobs" | "fires", rows: readonly unknown[], nextCursor?: string) {
  return {
    title: `${rows.length} ${label}`,
    metadata: {},
    ...Truncate.structuredOutput({ [collection]: rows, nextCursor }, (recoverable, output) => ({
      collection,
      count: rows.length,
      nextCursor,
      preview: Truncate.headTailPreview(output, { maxBytes: LIVE_OUTPUT_PREVIEW_BYTES, recoverable }),
    })),
  }
}

function result(title: string, value: unknown) {
  return { title, output: JSON.stringify(value), metadata: {} }
}

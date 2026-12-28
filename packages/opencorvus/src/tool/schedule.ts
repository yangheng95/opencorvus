import { Tool } from "./tool"
import { Instance } from "@/project/instance"
import { scheduledToolOccurrenceFromContext } from "@/scheduler/tool-occurrence"
import { ScheduleToolParameters, executeScheduleToolInput } from "@/scheduler/schedule-operation"
export * from "@/scheduler/schedule-operation"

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
- **create_event** accepts an optional sessionId to resume an existing Session in this project. A Mission must have started. Omit sessionId to allocate a new Session for each matching event.
- **list_event** and **cancel_event** list and cancel event-triggered jobs.`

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

import { TaskActivityStatus } from "@/engine/model"
import z from "zod"
import { MissionAcceptanceGapSchema } from "@/mission/acceptance-gap"
import { ArtifactLocatorSchema } from "@opencorvus-ai/plugin/artifact-catalog"
import { TaskObservationAnchorSchema } from "@/engine/task-observation-schema"

const PanelTaskAcceptanceLedger = z
  .object({
    artifact_id: z.string().min(1),
    revision: z.number().int().positive(),
    previous_revision_artifact_id: z.string().min(1).nullable(),
    gap: MissionAcceptanceGapSchema,
  })
  .strict()

const PanelTaskCancellationStatus = z.enum(["none", "cancelling"])
export const PanelTaskFailureResult = z.object({
  source: z.string().optional(),
  title: z.string().optional(),
  summary: z.string(),
})
export const PanelTaskResult = z.object({
  status: TaskActivityStatus,
  summary: z.string(),
  failure: PanelTaskFailureResult.optional(),
})
export const PanelQueryTaskErrorRow = z
  .object({
    taskID: z.string(),
    error: z.string(),
  })
  .strict()
export const PanelQueryTaskListRow = z
  .object({
    taskID: z.string(),
    title: z.string(),
    status: TaskActivityStatus,
    cancellationStatus: PanelTaskCancellationStatus.optional(),
  })
  .strict()
export const PanelTaskOperatorFollowUp = z.object({
  messageID: z.string().min(1),
  sessionID: z.string().min(1),
  timeCreated: z.number(),
  text: z.string().min(1),
})

export const PanelQueryTaskSummaryRow = PanelQueryTaskListRow.extend({
  created: z.number().optional(),
  started: z.number(),
  error: z.string().optional(),
  result: PanelTaskResult,
  pendingInteractions: z.number().int().nonnegative().optional(),
  operatorFollowUps: z.array(PanelTaskOperatorFollowUp).optional(),
  task_observation: TaskObservationAnchorSchema.optional(),
  acceptance_ledger: PanelTaskAcceptanceLedger.optional(),
  board: z.object({ headline: z.string().optional(), summary: z.string().optional() }).optional(),
  plan: z
    .object({
      goals: z.array(
        z.object({
          title: z.string(),
          activeSessionIDs: z.array(z.string()),
          reviewCount: z.number().int().nonnegative(),
        }),
      ),
      artifacts: z.array(z.object({ kind: z.string(), locator: ArtifactLocatorSchema })),
    })
    .optional(),
})
export const PanelQueryTaskRow = z.union([PanelQueryTaskSummaryRow, PanelQueryTaskErrorRow, PanelQueryTaskListRow])
export const PanelQueryTaskOutput = z.object({
  tasks: z.array(PanelQueryTaskRow),
  nextCursor: z.string().optional(),
})

import { type PanelTaskBoard, PANEL_ARTIFACT_PAGE_INITIAL_LIMIT, PanelTaskArtifactPage } from "./schemas"
import z from "zod"
import {
  PanelQueryTaskErrorRow,
  PanelQueryTaskRow,
  PanelQueryTaskSummaryRow,
  PanelTaskFailureResult,
  PanelTaskResult,
} from "@/panel/task-query"
import { nonEmptyString } from "./values"
import { Buffer } from "node:buffer"
import {
  ArtifactSchemaLimits,
  ArtifactSearchInputSchema,
  mintArtifactLocatorReference,
} from "@opencorvus-ai/plugin/artifact-catalog"
import { EngineService } from "@/task-api"
import { type TaskArtifactObservation } from "@/engine/task-observation-schema"
import {
  assertCurrentTaskArtifactObservation,
  currentTaskObservationAnchor,
  listTaskDirectOperatorFollowUps,
} from "@/engine/task-observation"
import { boundedArtifactPage } from "../artifact-batch"
import { readLatestTaskAcceptanceLedger } from "@/mission/acceptance-ledger"

function panelTaskFailure(board: PanelTaskBoard): z.infer<typeof PanelTaskFailureResult> | undefined {
  const failure = board.overview?.currentFailure
  if (failure) {
    return {
      source: failure.source,
      title: failure.title,
      summary: failure.summary,
    }
  }
  return undefined
}

function panelTaskResult(board: PanelTaskBoard): z.infer<typeof PanelTaskResult> {
  const failure = panelTaskFailure(board)
  const summary =
    failure?.summary ?? nonEmptyString(board.overview?.summary) ?? `${board.task.title} is ${board.task.status}.`
  return {
    status: board.task.status,
    summary,
    ...(failure ? { failure } : {}),
  }
}

export function panelStructuredOutput(value: unknown, context: string): string {
  const output = JSON.stringify(value)
  const bytes = Buffer.byteLength(output, "utf8")
  if (bytes > ArtifactSchemaLimits.structuredOutputBytes) {
    throw new Error(
      `${context} produced ${bytes} bytes, above the ${ArtifactSchemaLimits.structuredOutputBytes}-byte structured-output boundary`,
    )
  }
  return output
}

export async function panelTaskArtifactPage(
  query: ReturnType<typeof EngineService.createArtifactCatalogSearchBatch>,
  taskID: string,
  input: Omit<z.input<typeof ArtifactSearchInputSchema>, "limit"> & {
    observation: TaskArtifactObservation
    page_number: number
  },
  maxOutputBytes: number,
): Promise<string> {
  const { observation, page_number: requestedPageNumber, ...search } = input
  const assertCurrentObservation = () => {
    return assertCurrentTaskArtifactObservation(taskID, observation, "panel.query_task_artifacts")
  }

  assertCurrentObservation()
  const { output } = await boundedArtifactPage(
    PANEL_ARTIFACT_PAGE_INITIAL_LIMIT,
    async (limit) => {
      assertCurrentObservation()
      return query(taskID, { ...search, limit })
    },
    (page) =>
      JSON.stringify(
        PanelTaskArtifactPage.parse({
          taskID,
          ...assertCurrentObservation(),
          page_number: requestedPageNumber,
          next_page_number: page.next_cursor ? requestedPageNumber + 1 : null,
          next_cursor: page.next_cursor,
          entries: page.entries.map((entry) => ({ ...entry, artifact_locator_ref: mintArtifactLocatorReference() })),
          catalog_total: page.catalog_total,
          filtered_total: page.filtered_total,
          catalog_complete: page.catalog_complete,
          metadata_truncated: page.metadata_truncated,
          provider_errors: page.provider_errors,
          resolution: page.resolution,
        }),
      ),
    maxOutputBytes,
  )
  return output
}

async function panelTaskSummaryRow(board: PanelTaskBoard): Promise<z.infer<typeof PanelQueryTaskSummaryRow>> {
  const taskObservation = currentTaskObservationAnchor(board.task.id)
  const acceptanceLedger = readLatestTaskAcceptanceLedger(board.task.id)
  const operatorFollowUps = listTaskDirectOperatorFollowUps(board.task.id)
  return PanelQueryTaskSummaryRow.parse({
    taskID: board.task.id,
    title: board.task.title,
    status: board.task.status,
    cancellationStatus: board.task.cancellation?.status === "cancelling" ? "cancelling" : "none",
    created: board.task.time?.created,
    started: board.task.time.started,
    result: panelTaskResult(board),
    ...(operatorFollowUps.length > 0 ? { operatorFollowUps } : {}),
    task_observation: taskObservation,
    ...(acceptanceLedger
      ? {
          acceptance_ledger: {
            artifact_id: acceptanceLedger.artifactID,
            revision: acceptanceLedger.revision.revision,
            previous_revision_artifact_id: acceptanceLedger.revision.previous_revision_artifact_id,
            gap: acceptanceLedger.revision.gap,
          },
        }
      : {}),
  })
}

export async function panelQueryTaskRow(
  taskID: string,
  input: { includeInteractions?: boolean; include?: Array<"board" | "plan"> },
): Promise<z.infer<typeof PanelQueryTaskRow>> {
  try {
    const board = await EngineService.getBoard(taskID)
    const item: z.infer<typeof PanelQueryTaskRow> = {
      ...(await panelTaskSummaryRow(board)),
      ...(input.includeInteractions
        ? {
            pendingInteractions: (board.interactions ?? []).filter((req) => req.status === "pending").length,
          }
        : {}),
      ...(input.include?.includes("board")
        ? { board: { headline: board.overview?.headline, summary: board.overview?.summary } }
        : {}),
      ...(input.include?.includes("plan")
        ? {
            plan: {
              goals: board.goals.map((goal) => ({
                title: goal.goalTitle,
                activeSessionIDs: goal.activity.activeSessionIDs,
                reviewCount: goal.reviewAssociations.length,
              })),
              artifacts: board.artifacts
                .filter(
                  (artifact) => artifact.kind === "requirement_set" || artifact.kind === "architect_contract_graph",
                )
                .map((artifact) => ({ kind: artifact.kind, locator: artifact.locator })),
            },
          }
        : {}),
    }
    return PanelQueryTaskRow.parse(item)
  } catch (err) {
    return PanelQueryTaskErrorRow.parse({ taskID, error: err instanceof Error ? err.message : String(err) })
  }
}

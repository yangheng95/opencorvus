import fs from "node:fs/promises"
import path from "node:path"
import crypto from "node:crypto"
import { EXTERNAL_BENCHMARK_SCHEMA_VERSION, failureObservationReceipt } from "./contract"
import { outputDirectory, runID, runKey, trial } from "./trial-context"
import { redactor } from "./trial-provider"
import { latestObservationAt, latestObservation } from "./trial-observation"

export async function writeEvidenceManifest() {
  const entries = await fs.readdir(outputDirectory, { withFileTypes: true })
  const files = await Promise.all(
    entries
      .filter((entry) => entry.isFile() && entry.name !== "evidence-manifest.json")
      .sort((left, right) => left.name.localeCompare(right.name))
      .map(async (entry) => {
        const bytes = await fs.readFile(path.join(outputDirectory, entry.name))
        return {
          path: entry.name,
          bytes: bytes.byteLength,
          sha256: crypto.createHash("sha256").update(bytes).digest("hex"),
        }
      }),
  )
  await fs.writeFile(
    path.join(outputDirectory, "evidence-manifest.json"),
    redactor.diagnosticJSON(
      {
        schema_version: EXTERNAL_BENCHMARK_SCHEMA_VERSION,
        run_id: runID,
        run_key: runKey,
        generated_at: Date.now(),
        files,
      },
      2,
    ) + "\n",
    "utf8",
  )
}

export async function captureFailureObservationEvidence() {
  const runtimeActivity = trial.runtimeActivityDiagnostics?.() ?? null
  const receipt = {
    ...(await failureObservationReceipt({
      runID,
      runKey,
      taskID: trial.taskID,
      missionID: trial.missionID,
      missionSessionID: trial.missionSessionID,
      taskIDs: trial.taskIDs,
      capturedAt: latestObservationAt ?? Date.now(),
      projection: trial.projection,
      observation: latestObservation,
    })),
    launch_mode: "mission",
    runtime_activity: runtimeActivity,
  }
  if (latestObservation) {
    const artifacts = [
      ["latest-board.json", latestObservation.board],
      ["opencorvus-transcript.json", latestObservation.transcript],
      ["mission-transcript.json", latestObservation.missionTranscript],
      [
        "task-transcripts.json",
        latestObservation.tasks.map((task) => ({ task_id: task.task_id, transcript: task.transcript })),
      ],
      [
        "task-interactions.json",
        latestObservation.tasks.map((task) => ({ task_id: task.task_id, interactions: task.interactions })),
      ],
      ["opencorvus-trace.json", latestObservation.trace],
      ["opencorvus-interactions.json", latestObservation.interactions],
    ] as const
    await Promise.all(
      artifacts.map(([name, value]) =>
        fs.writeFile(path.join(outputDirectory, name), redactor.diagnosticJSON(value, 2) + "\n", {
          encoding: "utf8",
          flag: "wx",
        }),
      ),
    )
  }
  if (runtimeActivity) {
    await fs.writeFile(
      path.join(outputDirectory, "runtime-activity-diagnostics.json"),
      redactor.diagnosticJSON(runtimeActivity, 2) + "\n",
      { encoding: "utf8", flag: "wx" },
    )
  }
  await fs.writeFile(
    path.join(outputDirectory, "failure-observation-receipt.json"),
    redactor.diagnosticJSON(receipt, 2) + "\n",
    { encoding: "utf8", flag: "wx" },
  )
}

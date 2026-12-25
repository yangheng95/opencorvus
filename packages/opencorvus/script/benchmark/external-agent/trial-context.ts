import type { SessionReceipt } from "./evidence-model"
import fs from "node:fs/promises"
import path from "node:path"
import crypto from "node:crypto"
import { bootstrapIsolatedTestRuntime } from "@opencorvus-ai/util/test-runtime-environment"
import { benchmarkRunKey, installBenchmarkTerminationHandlers, type BenchmarkScheduledWake } from "./contract"
import { readBenchmarkSourceEvidence } from "./source-evidence"
import { parseArguments, loadFrozenCase, loadBatchAuthority } from "./trial-input"
import { verifySourceProjection } from "./trial-provider"
import { startAutomationBenchBridge } from "./bridge-client"

export const arguments_ = parseArguments(process.argv.slice(2))
export const runID = crypto.randomUUID()
export const startedAt = Date.now()
export const runKey = benchmarkRunKey(startedAt, runID)
export const caseID = `${arguments_.domain}:${arguments_.task}`
export const outputDirectory = path.join(
  arguments_.output,
  `${arguments_.domain}-${arguments_.task.replaceAll(".", "-")}-${arguments_.profile}`,
  runKey,
)
await fs.mkdir(outputDirectory, { recursive: true })
export const bridgeEventsPath = path.join(outputDirectory, "automationbench-events.jsonl")
export const initialWorldPath = path.join(outputDirectory, "automationbench-initial-world.json")
export const finalWorldPath = path.join(outputDirectory, "automationbench-final-world.json")
export const skillProjectionPath = path.join(outputDirectory, "skill-projection.json")
export const toolSocketDirectory = path.join("/run/opencorvus-automationbench", runID)
export const toolSocketPath = path.join(toolSocketDirectory, "tool.sock")

class TrialState {
  projection?: ReturnType<typeof import("./skill-evidence").auditSkillProjection>
  preflight?: Awaited<ReturnType<import("../../real-provider-audit").RealProviderAudit["preflight"]>>
  source: Awaited<ReturnType<typeof verifySourceProjection>> | undefined
  frozenCaseInfo: Awaited<ReturnType<typeof loadFrozenCase>> | undefined
  batchAuthority: Awaited<ReturnType<typeof loadBatchAuthority>> | undefined
  runSource: Awaited<ReturnType<typeof readBenchmarkSourceEvidence>> | undefined
  bridge: Awaited<ReturnType<typeof startAutomationBenchBridge>> | undefined
  isolatedRuntime: Awaited<ReturnType<typeof bootstrapIsolatedTestRuntime>> | undefined
  isolatedData = ""
  projectDirectory = ""
  backend: { url: URL; stop(closeActiveConnections?: boolean): Promise<void> } | undefined
  waitForIngressDeliveryHooks: (() => Promise<void>) | undefined
  waitForProtocolDeliveryIdle: (() => Promise<void>) | undefined
  drainMissionSchedulerMessages: (() => Promise<void>) | undefined
  missionSchedulerSettlement:
    | (() => {
        passed: boolean
        pendingInboxIDs: string[]
        leasedInboxIDs: string[]
        unansweredInboxIDs: string[]
        deadLetterInboxIDs: string[]
        invalidTerminalInboxIDs: string[]
      })
    | undefined
  pendingDelayedWakeSchedule:
    | ((input: {
        projectID: string
        sessionIDs: readonly string[]
        taskIDs: readonly string[]
      }) => Array<BenchmarkScheduledWake & { projectID: string }>)
    | undefined
  activeMissionSchedulerDrain: Promise<void> | undefined
  missionSchedulerDrainError: unknown
  disposeAudit: (() => void) | undefined
  closeDatabase: (() => void) | undefined
  runtimeLogPath = ""
  flushRuntimeLog: (() => Promise<void>) | undefined
  taskID: string | undefined
  taskIDs: string[] = []
  missionID: string | undefined
  missionSessionID: string | undefined
  missionSessionReceipt: SessionReceipt | undefined
  scheduledWakeProjectionKey = ""
  independentTranscriptSurface:
    | Array<{
        surface: "mission" | "task"
        owner_id: string
        message_id: string
        session_id: string
      }>
    | undefined
  captureIndependentTranscriptSurface: (() => Promise<TrialState["independentTranscriptSurface"]>) | undefined
  readSessionActivity: typeof import("@/session/status").SessionStatus.getActivity | undefined
  runtimeActivityDiagnostics: (() => Record<string, unknown>) | undefined
  projectInitReceipt: { created: boolean } | undefined
  stage = "source_preflight"
  agentUID: number | undefined
  leaseAcquired = false
  terminationSignal: "SIGINT" | "SIGTERM" | undefined
}
export const trial = new TrialState()
export const scheduledWakeEvidence: Array<Record<string, unknown>> = []

export const terminationAbort = new AbortController()
const requestTermination = (signal: "SIGINT" | "SIGTERM") => {
  if (trial.terminationSignal) return
  trial.terminationSignal = signal
  terminationAbort.abort(new Error(`Benchmark runner received ${signal}`))
  trial.bridge?.process.kill("SIGTERM")
}
export const removeTerminationHandlers = installBenchmarkTerminationHandlers(requestTermination)

export function throwIfTerminationRequested() {
  if (trial.terminationSignal) throw new Error(`Benchmark runner received ${trial.terminationSignal}`)
}

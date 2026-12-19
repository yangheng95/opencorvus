export const KernelLimits = Object.freeze({
  regularRepeats: 3,
  riskRepeats: 5,
  maxAttempts: 2,
  steps: 20,
  longSteps: 40,
  timeout: 180000,
  longTimeout: 600000,
  parallelRuns: 2,
  parallelPlans: 2,
})

export function replayDeadline(planDeadline: number, started: number, long: boolean) {
  return Math.min(planDeadline, started + (long ? KernelLimits.longTimeout : KernelLimits.timeout))
}

export const daemonLimits = Object.freeze({
  initialPatrolDelayMs: 15_000,
  maximumPatrolIntervalMs: 30 * 60_000,
  maintenanceRetryMs: 60_000,
  automaticParallelism: 2,
  breakerAttempts: 3,
})

export const decisionLimits = Object.freeze({
  maxModelCalls: 3,
  maxToolCalls: 4,
  toolResultTokens: 1500,
  totalToolTokens: 4000,
  pageSize: 24,
  evidencePerCall: 3,
  safetyMargin: (capacity: number) => Math.max(128, Math.ceil(0.05 * capacity)),
})

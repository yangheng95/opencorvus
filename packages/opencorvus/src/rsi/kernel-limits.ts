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

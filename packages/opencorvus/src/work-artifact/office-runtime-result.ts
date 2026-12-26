import { NamedError } from "@opencorvus-ai/util/error"
import z from "zod"

const WorkArtifactErrorData = z.object({ message: z.string(), evidence: z.unknown() })

function workArtifactErrorMessage(label: string, evidence: unknown): string {
  const detail = JSON.stringify(evidence ?? null)
  return `${label}: ${detail.length > 4096 ? `${detail.slice(0, 4096)}…` : detail}`
}

export class WorkArtifactRuntimeError extends NamedError.create("WorkArtifactRuntimeError", WorkArtifactErrorData) {
  constructor(label: string, evidence: Readonly<Record<string, unknown>>, cause?: unknown) {
    super({ message: workArtifactErrorMessage(label, evidence), evidence }, { cause })
  }
}

export function parseWorkArtifactRuntimeJson(stdout: Uint8Array, label: string): Record<string, unknown> {
  if (stdout.length > 2 * 1024 * 1024) throw new Error(`${label} returned excessive JSON output`)
  let value: unknown
  try {
    value = JSON.parse(Buffer.from(stdout).toString("utf8"))
  } catch (error) {
    throw new Error(`${label} returned invalid JSON`, { cause: error })
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${label} returned a non-object`)
  const record = value as Record<string, unknown>
  if (record.success !== true) throw new WorkArtifactRuntimeError(`${label} did not report success`, record)
  return record
}

export class WorkArtifactBatchError extends NamedError.create("WorkArtifactBatchError", WorkArtifactErrorData) {
  constructor(evidence: unknown) {
    super({
      message: workArtifactErrorMessage("OfficeCLI batch did not complete the entire authoring plan", evidence),
      evidence: evidence ?? null,
    })
  }
}

export function assertCompleteWorkArtifactBatch(result: Record<string, unknown>, expectedCommands: number): void {
  const parsed = z
    .object({
      results: z.array(z.object({ index: z.number().int(), success: z.boolean() })),
      summary: z.object({
        total: z.number().int(),
        executed: z.number().int(),
        succeeded: z.number().int(),
        failed: z.number().int(),
        skipped: z.number().int(),
      }),
    })
    .safeParse(result.data)
  if (!parsed.success) throw new WorkArtifactBatchError(result.data)
  const { results, summary } = parsed.data
  if (
    summary.total !== expectedCommands ||
    summary.executed !== expectedCommands ||
    summary.succeeded !== expectedCommands ||
    summary.failed !== 0 ||
    summary.skipped !== 0 ||
    results.length !== expectedCommands ||
    results.some((result, index) => result.index !== index || result.success !== true)
  )
    throw new WorkArtifactBatchError(result.data)
}

function workArtifactRuntimeIssueError(result: Record<string, unknown>, label: string): Error {
  return new WorkArtifactRuntimeError(`${label} reported Office issues`, { report: result.data ?? null })
}

export function assertZeroWorkArtifactRuntimeIssueCount(result: Record<string, unknown>, label: string): void {
  const data = result.data
  if (!data || typeof data !== "object" || Array.isArray(data) || (data as Record<string, unknown>).count !== 0)
    throw workArtifactRuntimeIssueError(result, label)
}

// The pinned OfficeCLI DocumentIssue protocol uses Error=0, Warning=1, Info=2.
// Information remains visible in the original Tool result for editorial review.
const WorkArtifactRuntimeIssueReport = z
  .object({
    count: z.number().int().nonnegative(),
    issues: z.array(z.object({ severity: z.union([z.literal(0), z.literal(1), z.literal(2)]) }).passthrough()),
  })
  .passthrough()

export function assertWorkArtifactRuntimeIssues(result: Record<string, unknown>, label: string) {
  const parsed = WorkArtifactRuntimeIssueReport.safeParse(result.data)
  if (
    !parsed.success ||
    parsed.data.count !== parsed.data.issues.length ||
    parsed.data.issues.some((issue) => issue.severity !== 2)
  )
    throw workArtifactRuntimeIssueError(result, label)
  return parsed.data
}

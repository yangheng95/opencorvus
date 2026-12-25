import fs from "node:fs/promises"
import path from "node:path"
import { isDeepStrictEqual } from "node:util"
import type { TextStreamPart, ToolSet } from "../../packages/opencorvus/node_modules/ai"

export type NativeCase = {
  case_index: number
  domain: string
  task: string
  example_id: string | number
  task_contract_sha256: string
}
export type NativeTrialIdentity = {
  case_index: number
  runtime_revision: string
  model: string
  reasoning_effort: string
  manifest_sha256: string
  max_response_steps: number
  inactivity_ms: number
}

function inputMismatch(index: number, cause?: unknown) {
  const code = "native_terminal_input_identity_mismatch"
  return Object.assign(new Error(code + ":" + index, { cause }), { code, case_index: index })
}

export function nativeInputEnvelope(
  start: NativeTrialIdentity & { run_id: string; started_at: number },
  selected: NativeCase,
) {
  const { case_index, ...identity } = start
  if (case_index !== selected.case_index) throw inputMismatch(case_index)
  return { ...identity, case: selected }
}

export function decodeNativeInputEnvelope(value: unknown, selected: NativeCase) {
  if (!value || typeof value !== "object" || !("case" in value) || !isDeepStrictEqual(value.case, selected))
    throw inputMismatch(selected.case_index)
  if (
    !("run_id" in value) ||
    typeof value.run_id !== "string" ||
    !("started_at" in value) ||
    typeof value.started_at !== "number" ||
    !Number.isSafeInteger(selected.case_index)
  )
    throw inputMismatch(selected.case_index)
  const input = value as Record<string, unknown> & { case: NativeCase; run_id: string; started_at: number }
  return { ...input, case_index: input.case.case_index }
}

export async function readNativeTerminal({
  caseOutput,
  selectedCase,
  identity,
  python,
  harness,
  children,
  admission,
}: {
  caseOutput: string
  selectedCase: NativeCase
  identity: NativeTrialIdentity
  python: string
  harness: string
  children: Set<ReturnType<typeof Bun.spawn>>
  admission: { assertOpen(): void }
}) {
  const caseIndex = identity.case_index
  if (caseIndex !== selectedCase.case_index) throw inputMismatch(caseIndex)
  const [start, result, input] = await Promise.all([
    fs.readFile(path.join(caseOutput, "run-start.json"), "utf8").then(JSON.parse),
    fs.readFile(path.join(caseOutput, "result.json"), "utf8").then(JSON.parse),
    fs.readFile(path.join(caseOutput, "input.json"), "utf8").then(
      (body) => {
        try {
          return decodeNativeInputEnvelope(JSON.parse(body), selectedCase)
        } catch (cause) {
          throw inputMismatch(caseIndex, cause)
        }
      },
      (error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT") throw error
        return undefined
      },
    ),
  ])
  const fieldsMatch = (record: Record<string, unknown>) =>
    Object.entries(identity).every(([key, value]) => record[key] === value)
  if (
    !auditNativeTerminalEnvelope(start, result).passed ||
    !fieldsMatch(start) ||
    !fieldsMatch(result) ||
    !["scored", "unscored_infrastructure_failure"].includes(result.status)
  ) {
    throw new Error(`native_terminal_identity_mismatch:${caseIndex}`)
  }
  if (input) {
    if (!fieldsMatch(input) || input.run_id !== result.run_id || input.started_at !== start.started_at)
      throw inputMismatch(caseIndex)
  }
  if (result.status === "scored" && (!input || result.replay?.passed !== true)) {
    throw new Error(`native_terminal_replay_mismatch:${caseIndex}`)
  }
  if (
    result.status === "unscored_infrastructure_failure" &&
    (typeof result.error !== "string" ||
      result.error.length === 0 ||
      !["setup", "official_world", "model_execution", "official_scoring", "official_replay"].includes(
        result.failure_stage,
      ) ||
      (result.failure_stage !== "setup" && result.failure_stage !== "official_world" && !input))
  ) {
    throw new Error(`native_terminal_failure_contract:${caseIndex}`)
  }
  if (result.status === "scored") {
    if (!result.score || typeof result.score !== "object") {
      throw new Error(`native_terminal_score_missing:${caseIndex}`)
    }
    admission.assertOpen()
    const replay = Bun.spawn(
      [
        python,
        path.join(harness, "verify_automationbench_replay.py"),
        "--domain",
        selectedCase.domain,
        "--task",
        selectedCase.task,
        "--events",
        path.join(caseOutput, "world/automationbench-events.jsonl"),
        "--initial-world",
        path.join(caseOutput, "world/automationbench-initial-world.json"),
        "--final-world",
        path.join(caseOutput, "world/automationbench-final-world.json"),
      ],
      { stdin: "pipe", stdout: "pipe", stderr: "pipe" },
    )
    children.add(replay)
    replay.stdin.write(JSON.stringify(result.score))
    replay.stdin.end()
    const [exitCode, stdout, stderr] = await Promise.all([
      replay.exited,
      new Response(replay.stdout).text(),
      new Response(replay.stderr).text(),
    ]).finally(() => children.delete(replay))
    const verified = exitCode === 0 ? JSON.parse(stdout) : undefined
    if (exitCode !== 0 || verified?.passed !== true || !isDeepStrictEqual(verified, result.replay)) {
      throw new Error(`native_terminal_replay_mismatch:${caseIndex}:${stderr.trim() || exitCode}`)
    }
  }
  return result
}

export function awaitNativeOperation<T>(operation: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason)
    operation.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort))
    if (signal.aborted) reject(signal.reason)
    else signal.addEventListener("abort", abort, { once: true })
  })
}

export function requireScorableNativeCompletion(finishReason: string, signal: AbortSignal): "ready_for_official_score" {
  if (signal.aborted) throw signal.reason
  if (!["stop", "tool-calls", "length", "content-filter"].includes(finishReason))
    throw new Error(`unscored_native_finish:${finishReason}`)
  return "ready_for_official_score"
}

export function nativeStreamEvidence<T extends ToolSet>(
  part: TextStreamPart<T>,
  redactHeaders: (headers: Record<string, string>) => unknown,
): unknown {
  if (part.type === "finish-step" && part.response?.headers)
    return { ...part, response: { ...part.response, headers: redactHeaders(part.response.headers) } }
  return part
}

export function parseNativeCaseIndexes(value: string, caseCount: number): number[] {
  const selected = new Set<number>()
  for (const token of value
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean)) {
    const match = /^(\d+)(?:-(\d+))?$/.exec(token)
    if (!match) throw new Error("native_case_selection_invalid")
    const first = Number(match[1])
    const last = Number(match[2] ?? match[1])
    if (!Number.isSafeInteger(first) || !Number.isSafeInteger(last) || first < 1 || last < first || last > caseCount) {
      throw new Error("native_case_selection_out_of_manifest")
    }
    for (let index = first; index <= last; index++) {
      if (selected.has(index)) throw new Error("native_case_selection_duplicate")
      selected.add(index)
    }
  }
  if (selected.size === 0) throw new Error("native_case_selection_empty")
  return [...selected]
}

export function auditNativeBatchSettlement(input: {
  selected: readonly number[]
  outcomes: ReadonlyArray<{ case_index: number; status: string }>
}) {
  const selected = [...input.selected].sort((left, right) => left - right)
  const terminal = input.outcomes
    .filter((item) => ["scored", "unscored_infrastructure_failure"].includes(item.status))
    .map((item) => item.case_index)
    .sort((left, right) => left - right)
  const violations = [
    ...(new Set(input.outcomes.map((item) => item.case_index)).size === input.outcomes.length
      ? []
      : ["native_terminal_case_duplicate"]),
    ...(JSON.stringify(selected) === JSON.stringify(terminal) ? [] : ["native_terminal_case_coverage"]),
  ]
  return { passed: violations.length === 0, violations }
}

export function auditNativeTerminalEnvelope(start: Record<string, unknown>, result: Record<string, unknown>) {
  const runID = start.run_id
  const startedAt = start.started_at
  const finishedAt = result.finished_at
  const passed =
    typeof runID === "string" &&
    runID.length > 0 &&
    result.run_id === runID &&
    typeof startedAt === "number" &&
    Number.isSafeInteger(startedAt) &&
    startedAt >= 0 &&
    result.started_at === startedAt &&
    typeof finishedAt === "number" &&
    Number.isSafeInteger(finishedAt) &&
    finishedAt >= startedAt
  return { passed, reason: passed ? null : "native_terminal_envelope_mismatch" }
}

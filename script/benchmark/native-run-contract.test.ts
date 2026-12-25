import { expect, test } from "bun:test"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import crypto from "node:crypto"
import {
  auditNativeBatchSettlement,
  auditNativeTerminalEnvelope,
  awaitNativeOperation,
  nativeStreamEvidence,
  readNativeTerminal,
  nativeInputEnvelope,
  type NativeCase,
  parseNativeCaseIndexes,
  requireScorableNativeCompletion,
} from "./native-run-contract"
import { ProviderError } from "../../packages/opencorvus/src/provider/error"

test("world wait settles with the exact inactivity error", async () => {
  const abort = new AbortController()
  const pending = awaitNativeOperation(new Promise(() => {}), abort.signal)
  const error = new Error("native_provider_inactivity")
  abort.abort(error)
  await expect(pending).rejects.toBe(error)
})

test("already cancelled operations settle under the original cancellation contract", async () => {
  const abort = new AbortController()
  const error = new Error("native_provider_inactivity")
  abort.abort(error)
  await expect(awaitNativeOperation(Promise.reject(new Error("world_read_failed")), abort.signal)).rejects.toBe(error)
})

test("normal operation and natural completion enter official scoring", async () => {
  const abort = new AbortController()
  expect(await awaitNativeOperation(Promise.resolve("world_ready"), abort.signal)).toBe("world_ready")
  expect(requireScorableNativeCompletion("stop", abort.signal)).toBe("ready_for_official_score")
  abort.abort(new Error("native_provider_inactivity"))
  expect(() => requireScorableNativeCompletion("tool-calls", abort.signal)).toThrow("native_provider_inactivity")
})

test("transport headers use the existing provider redaction contract", () => {
  const step = {
    type: "finish-step" as const,
    finishReason: "stop" as const,
    rawFinishReason: "stop",
    providerMetadata: undefined,
    usage: {
      inputTokens: 4,
      outputTokens: 1,
      totalTokens: 5,
      inputTokenDetails: { noCacheTokens: 4, cacheReadTokens: 0, cacheWriteTokens: 0 },
      outputTokenDetails: { textTokens: 1, reasoningTokens: 0 },
    },
    performance: {
      effectiveOutputTokensPerSecond: 1,
      effectiveTotalTokensPerSecond: 5,
      outputTokensPerSecond: 1,
      inputTokensPerSecond: 4,
      stepTimeMs: 1000,
      responseTimeMs: 1000,
      timeToFirstOutputMs: 100,
      toolExecutionMs: {},
    },
    response: {
      id: "step-1",
      timestamp: new Date(0),
      modelId: "test",
      headers: {
        "set-cookie": "session=test-value",
        "content-type": "text/event-stream",
      },
    },
  }
  const evidence = nativeStreamEvidence(step, ProviderError.redactSensitiveProviderHeaders)
  expect(evidence).toEqual({
    ...step,
    response: {
      ...step.response,
      headers: {
        "set-cookie": "<redacted>",
        "content-type": "text/event-stream",
      },
    },
  })
})

test("native batch selection and terminal settlement preserve infrastructure failures in the fixed cohort", () => {
  const selected = parseNativeCaseIndexes("1-3,5", 5)
  expect(selected).toEqual([1, 2, 3, 5])
  expect(
    auditNativeBatchSettlement({
      selected,
      outcomes: [
        { case_index: 1, status: "scored" },
        { case_index: 2, status: "unscored_infrastructure_failure" },
        { case_index: 3, status: "scored" },
        { case_index: 5, status: "scored" },
      ],
    }),
  ).toEqual({ passed: true, violations: [] })
})

test("native terminal identity requires a nonempty run and monotonic safe timestamps", () => {
  expect(auditNativeTerminalEnvelope({}, { finished_at: 1 })).toEqual({
    passed: false,
    reason: "native_terminal_envelope_mismatch",
  })
  expect(
    auditNativeTerminalEnvelope(
      { run_id: "run-1", started_at: 100 },
      { run_id: "run-1", started_at: 100, finished_at: 1 },
    ),
  ).toEqual({ passed: false, reason: "native_terminal_envelope_mismatch" })
  expect(
    auditNativeTerminalEnvelope(
      { run_id: "run-1", started_at: 100 },
      { run_id: "run-1", started_at: 100, finished_at: 101 },
    ),
  ).toEqual({ passed: true, reason: null })
})

test("fresh and resumed terminals use the frozen nested case and replay independently of runner edits", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "opencorvus-native-batch-"))
  const output = path.join(root, "output")
  const harness = path.join(root, "harness")
  const runner = path.join(root, "runner.ts")
  const python = Bun.which("python") ?? Bun.which("python3")
  if (!python) throw new Error("Python is required for the native replay contract test")
  const manifestBody = JSON.stringify({
    selection: { count: 2 },
    cases: [
      { case_index: 1, domain: "test", task: "test.one", example_id: "one", task_contract_sha256: "contract" },
      { case_index: 2, domain: "test", task: "test.two" },
    ],
  })
  const manifestSHA256 = crypto.createHash("sha256").update(manifestBody).digest("hex")
  await Promise.all([
    fs.mkdir(path.join(output, "case-001-attempt-1"), { recursive: true }),
    fs.mkdir(path.join(output, "case-002-attempt-1"), { recursive: true }),
    fs.mkdir(harness, { recursive: true }),
  ])
  await Promise.all([
    fs.writeFile(
      path.join(harness, "verify_automationbench_replay.py"),
      [
        "import json, sys, pathlib",
        "options = dict(zip(sys.argv[1::2],sys.argv[2::2]))",
        "score = json.load(sys.stdin)",
        "events = pathlib.Path(options['--events']).read_text()",
        "passed = options['--task'] == 'test.one' and score['score'] == len(events.splitlines())",
        "print(json.dumps({'passed': passed}))",
      ].join("\n"),
    ),
    fs.writeFile(runner, "// original runner\n"),
  ])
  const selected: NativeCase = JSON.parse(manifestBody).cases[0]
  const runtimeRevision = "frozen-runtime"
  const sourceIdentity = {
    "runner.ts": crypto
      .createHash("sha256")
      .update(await fs.readFile(runner))
      .digest("hex"),
  }
  const identity = {
    runtime_revision: runtimeRevision,
    model: "openai/gpt-5.6-luna",
    reasoning_effort: "medium",
    manifest_sha256: manifestSHA256,
    max_response_steps: 50,
    inactivity_ms: 600_000,
  }
  await Promise.all([
    fs.writeFile(
      path.join(output, "case-001-attempt-1/run-start.json"),
      JSON.stringify({ run_id: "run-1", started_at: 1, case_index: 1, ...identity }),
    ),
    fs.writeFile(
      path.join(output, "case-001-attempt-1/input.json"),
      JSON.stringify({
        ...nativeInputEnvelope({ run_id: "run-1", started_at: 1, case_index: 1, ...identity }, selected),
        source_files: sourceIdentity,
      }),
    ),
    fs.writeFile(
      path.join(output, "case-001-attempt-1/result.json"),
      JSON.stringify({
        run_id: "run-1",
        started_at: 1,
        finished_at: 2,
        case_index: 1,
        status: "scored",
        score: { score: 1 },
        replay: { passed: true },
        ...identity,
      }),
    ),
    fs.writeFile(
      path.join(output, "case-002-attempt-1/run-start.json"),
      JSON.stringify({ run_id: "run-2", started_at: 3, case_index: 2, ...identity }),
    ),
    fs.mkdir(path.join(output, "case-001-attempt-1/world"), { recursive: true }),
    fs.writeFile(
      path.join(output, "case-002-attempt-1/result.json"),
      JSON.stringify({
        run_id: "run-2",
        started_at: 3,
        finished_at: 4,
        case_index: 2,
        status: "unscored_infrastructure_failure",
        failure_stage: "setup",
        error: "setup failed",
        ...identity,
      }),
    ),
  ])
  await Promise.all([
    fs.writeFile(path.join(output, "case-001-attempt-1/world/automationbench-events.jsonl"), '{"event":"completed"}\n'),
    fs.writeFile(path.join(output, "case-001-attempt-1/world/automationbench-initial-world.json"), "{}"),
    fs.writeFile(path.join(output, "case-001-attempt-1/world/automationbench-final-world.json"), "{}"),
  ])
  const read = (selectedCase: NativeCase) =>
    readNativeTerminal({
      identity: { ...identity, case_index: selectedCase.case_index },
      selectedCase,
      caseOutput: path.join(output, selectedCase.case_index === 1 ? "case-001-attempt-1" : "case-002-attempt-1"),
      children: new Set(),
      python,
      harness,
      admission: { assertOpen() {} },
    })
  try {
    const fresh = await read(selected)
    expect(fresh).toMatchObject({ run_id: "run-1", status: "scored", score: { score: 1 }, replay: { passed: true } })
    await fs.appendFile(runner, "// harmless comment\n")
    expect(await read(selected)).toEqual(fresh)
    const failed = await read({ ...selected, case_index: 2 })
    expect(failed).toMatchObject({ status: "unscored_infrastructure_failure", failure_stage: "setup" })
    expect(auditNativeBatchSettlement({ selected: [1, 2], outcomes: [fresh, failed] })).toEqual({
      passed: true,
      violations: [],
    })
    await fs.writeFile(path.join(output, "case-001-attempt-1/world/automationbench-events.jsonl"), "")
    await expect(read(selected)).rejects.toThrow("native_terminal_replay_mismatch:1")
    const file = path.join(output, "case-001-attempt-1/input.json")
    const input = JSON.parse(await fs.readFile(file, "utf8"))
    await fs.writeFile(file, JSON.stringify({ ...input, case: { ...selected, case_index: 2 } }))
    await expect(read(selected)).rejects.toMatchObject({
      code: "native_terminal_input_identity_mismatch",
      case_index: 1,
    })
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})

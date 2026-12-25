import { expect, test } from "bun:test"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import z from "zod"
import { timelineOrderKey } from "../src/timeline/order"
import {
  CredentialRedactor,
  RealProviderAudit,
  selectedCredential,
  parseProviderFile,
  sourceAuthSecretLeaves,
} from "../script/real-provider-audit"
import { collectTaskHistory } from "../script/task-history"
import { verifySourceProjection } from "../script/benchmark/external-agent/trial-provider"
import {
  parseRequiredJsonResponse,
  EmptySuccessfulJsonResponseError,
  auditTaskOutcome,
  auditBatchReceiptRedaction,
} from "../script/benchmark/external-agent/contract"
import { decodeBenchmarkEvents } from "../script/benchmark/external-agent/event-record"
import { updateActiveLeases } from "../script/benchmark/external-agent/trial-lease"
import { currentLeaseOwner } from "../script/benchmark/external-agent/lease-owner"
import { batchArtifactName, decodeBatchArtifact } from "../script/benchmark/external-agent/batch-artifact"

const entry = <const T>(info: T) => ({ generation: crypto.randomUUID(), info })
test("saved credentials bind the exact selected provider and redact typed diagnostics", () => {
  expect(() => parseProviderFile('{"secret":"incomplete', "auth.json")).toThrow("Invalid Provider JSON in auth.json")
  const redactor = new CredentialRedactor()
  const source = {
    selected: entry({ type: "api", key: "ab:12" }),
    unrelated: entry({ type: "oauth", access: "access/value", refresh: "refresh+value", expires: Date.now() + 360000 }),
    hosted: entry({ type: "wellknown", key: "org-key", token: "org-value" }),
  }
  expect(selectedCredential(source, "selected", redactor)).toEqual(source.selected.info)
  expect(sourceAuthSecretLeaves(source).map((item) => item.value)).toEqual([
    "ab:12",
    "access/value",
    "refresh+value",
    "org-key",
    "org-value",
  ])
  expect(
    JSON.parse(redactor.serialize({ diagnostic: "ab:12 access%2Fvalue refresh+value org-value", status: 200 })),
  ).toEqual({ diagnostic: "[REDACTED] [REDACTED] [REDACTED] [REDACTED]", status: 200 })
  expect(() =>
    selectedCredential({ ...source, selected: entry({ type: "api", key: "" }) }, "selected", redactor),
  ).toThrow("Selected Provider has no usable saved credential")
})

test("model projection is checked independently of credential availability", async () => {
  const sourceData = await fs.mkdtemp(path.join(os.tmpdir(), "wave75-catalog-"))
  try {
    await fs.writeFile(
      path.join(sourceData, "auth.json"),
      JSON.stringify({ local: entry({ type: "api", key: "fixture/key" }) }),
    )
    await fs.writeFile(
      path.join(sourceData, "models.json"),
      JSON.stringify({ local: { models: { active: { id: "active" } } } }),
    )
    expect(await verifySourceProjection({ sourceData, model: "local/active" })).toMatchObject({
      providerID: "local",
      modelID: "active",
      credentialKind: "api",
    })
    await expect(verifySourceProjection({ sourceData, model: "local/missing" })).rejects.toThrow(
      "does not project exact model",
    )
  } finally {
    await fs.rm(sourceData, { recursive: true, force: true })
  }
})

test("successful streams join to the exact session, input, assistant and model", () => {
  using audit = new RealProviderAudit("model", 5)
  const reply = { id: "assistant", parentID: "accepted", sessionID: "owned", acceptedInputMessageIDs: ["accepted"] }
  const observed = (sessionID: string, requestID: string, assistantMessageID: string) => {
    audit.requests.push({
      model: "model",
      streaming: true,
      status: 200,
      response_reader: {
        boundary: "provider-source-reader",
        identityState: "observed",
        state: "settled",
        byteCount: 10,
        requestContext: {
          sessionID,
          origin: "user",
          streamRequest: { requestID, agentID: "chat", providerID: "local", modelID: "model", apiModelID: "model" },
          activity: { id: "activity", attempt: 1, assistantMessageID },
        },
      },
    })
  }
  observed("other", "accepted", "assistant")
  observed("owned", "older", "assistant")
  observed("owned", "accepted", "another")
  expect(() => audit.requireReply("local/model", "owned", "accepted", reply)).toThrow(
    "Missing matching streamed Provider request",
  )
  observed("owned", "accepted", "assistant")
  expect(audit.requireReply("local/model", "owned", "accepted", reply)).toBe("accepted")
})

test("task history preserves early tool evidence across same-time pages", async () => {
  const rows = Array.from({ length: 321 }, (_, sequence) => {
    const id = "message-" + String(sequence).padStart(3, "0")
    return {
      info: {
        id,
        sessionID: "session",
        role: "assistant",
        time: { created: 11 },
        orderKey: timelineOrderKey({ domain: "message", time: 11, id }),
      },
      parts: [{ id: "part-" + sequence, type: "tool", tool: sequence === 0 ? "skill" : "read" }],
    }
  })
  const cursors: string[] = []
  const history = await collectTaskHistory("task", async (route) => {
    const query = new URL(route, "http://localhost").searchParams
    const end = query.has("before_id") ? rows.findIndex((row) => row.info.id === query.get("before_id")) : rows.length
    if (end !== rows.length) {
      cursors.push(query.get("before_id")!)
      expect([query.get("before"), query.get("before_order_key")]).toEqual(["11", rows[end].info.orderKey])
    }
    return rows.slice(Math.max(0, end - Number(query.get("limit"))), end)
  })
  expect(cursors).toEqual(["message-161", "message-001"])
  expect(history).toEqual(rows)
})

test("only live event reads tolerate an unfinished final frame", () => {
  const event = { kind: "tool", sequence: 1 }
  const prefix = JSON.stringify(event) + "\n"
  expect(decodeBenchmarkEvents(prefix + '{"kind":', "live")).toEqual([event])
  expect(() => decodeBenchmarkEvents(prefix + '{"kind":')).toThrow("Unterminated sealed benchmark event")
  expect(() => decodeBenchmarkEvents(prefix + "[]\n", "live")).toThrow("Invalid benchmark event at line 2")
  expect(parseRequiredJsonResponse('{"count":2}', "/count", z.object({ count: z.number() }).parse)).toEqual({
    count: 2,
  })
  expect(() => parseRequiredJsonResponse("", "/count", z.number().parse)).toThrow(EmptySuccessfulJsonResponseError)
  expect(() => parseRequiredJsonResponse('"2"', "/count", z.number().parse)).toThrow(z.ZodError)
})

test("batch identity round-trips all manifest slots and enforces the upper bound", () => {
  const id = crypto.randomUUID()
  for (let index = 1; index <= 120; index++) {
    for (const kind of ["plan", "receipt", "redaction-receipt"] as const)
      expect(decodeBatchArtifact(batchArtifactName(index, id, kind, 600), 600)).toEqual({ index, kind, runID: id })
  }
  expect(() => batchArtifactName(121, id, "plan", 600)).toThrow("Invalid batch artifact identity")
})

test("lease replacement retains the live owner through concurrent publication", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "wave75-lease-"))
  try {
    const owner = currentLeaseOwner()
    await Promise.all(
      ["a", "b"].map((run_id) =>
        updateActiveLeases(root, (active) => ({
          active: [
            ...active,
            {
              ...owner,
              run_id,
              case_id: run_id,
              profile: "base",
              started_at: Date.now(),
              batch_run_id: "run",
              batch_index: 120,
              batch_plan_sha256: "plan",
            },
          ],
        })),
      ),
    )
    const leases = await updateActiveLeases(root, (active) => ({ active }))
    expect(leases.active.map((row) => row.run_id).sort()).toEqual(["a", "b"])
    for (const lease of leases.active) expect(lease).toMatchObject(owner)
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})

test("inactive activity needs a settled successor after the last stop", () => {
  expect(auditTaskOutcome("inactive", []).outcome).toBe("invalid_terminal")
  expect(
    auditTaskOutcome("inactive", [], {
      taskID: "task",
      stopBoundaries: [{ eventID: "stop", settledAt: 9 }],
      occurrences: [
        {
          sessionID: "s",
          inputMessageID: "before",
          preparedAt: 8,
          events: [{ status: { type: "terminal", reason: "aborted" } }],
        },
        {
          sessionID: "s",
          inputMessageID: "next",
          preparedAt: 9,
          events: [{ status: { type: "terminal", reason: "completed" } }],
        },
      ],
    }),
  ).toMatchObject({ scored_terminal: true, outcome: "completed" })
})

test("a three-digit redaction publishes an independently auditable replacement receipt", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "wave75-redact-"))
  const plans = path.join(root, "batch-plans")
  try {
    await fs.mkdir(plans)
    const runID = crypto.randomUUID()
    const targetFileName = batchArtifactName(120, runID, "receipt", 600)
    const redactionFileName = batchArtifactName(120, runID, "redaction-receipt", 600)
    const target = path.join(plans, targetFileName)
    await fs.writeFile(
      path.join(root, "automationbench-case-set-600.json"),
      JSON.stringify({
        selection: { count: 600 },
        cases: Array.from({ length: 600 }, (_, i) => ({ case_index: i + 1 })),
      }),
    )
    await fs.writeFile(
      target,
      JSON.stringify({
        schema_version: 1,
        batch_index: 120,
        batch_run_id: runID,
        status: "failed",
        wave_1: {
          eligible: [],
          launched: [
            {
              case_index: 600,
              profile: "advanced",
              run_id: "run-600",
              run_status: "failed",
              exit_code: 1,
              stderr_tail: '"set-cookie": "fixture-cookie", "x-codex-turn-state": "fixture-state"',
            },
          ],
        },
      }),
    )
    const child = Bun.spawn(
      [
        process.execPath,
        path.resolve(import.meta.dir, "../script/benchmark/external-agent/redact-automationbench-batch-receipt.ts"),
        target,
      ],
      { stdout: "pipe", stderr: "pipe" },
    )
    const [status, stdout, stderr] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ])
    expect({ status, stderr }).toEqual({ status: 0, stderr: "" })
    expect(JSON.parse(stdout)).toMatchObject({ receipt: target, changed: 1 })
    const targetBytes = await fs.readFile(target)
    const redactionReceipt = JSON.parse(await fs.readFile(path.join(plans, redactionFileName), "utf8"))
    expect(
      auditBatchReceiptRedaction({ caseCount: 600, redactionFileName, redactionReceipt, targetFileName, targetBytes }),
    ).toMatchObject({
      passed: true,
      redacted_tail_count: 1,
    })
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
})

import { fingerprintPromptComposition } from "@/session/prompt-composition"
import { batchArtifactName, decodeBatchArtifact } from "../../script/benchmark/external-agent/batch-artifact"
import { describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import crypto from "node:crypto"
import {
  automationBenchRestrictedShellAuthority,
  automationBenchRestrictedShellSourceFile,
  AUTOMATIONBENCH_BASE_RESTRICTED_SHELL_SHA256,
  acquireAutomationBenchTrialLease,
  benchmarkActivitySignature,
  advanceBenchmarkActivityWindow,
  benchmarkInactivityDeadline,
  benchmarkRunKey,
  auditBenchmarkBunRuntime,
  auditBatchReceiptRedaction,
  automationBenchToolConfig,
  automationBenchHarnessRequest,
  automationBenchRunValidity,
  auditBenchmarkIsolation,
  summarizeProviderUsageRows,
  providerUsageMatchesModel,
  summarizeBenchmarkToolEvents,
  evidenceFileSetMatches,
  permanentRunInvalidation,
  analyzePromptComposition,
  auditPromptCompositionCoverage,
  auditTaskBoundPromptCompositionCoverage,
  auditDispatchedSkillCoverage,
  auditSkillEvidenceSeal,
  auditSkillProjection,
  auditTaskInfrastructureIncidents,
  auditTaskOutcome,
  auditTerminalQuiescence,
  auditMissionOutcome,
  auditMissionEvidenceLineage,
  auditMissionEvidenceCollections,
  auditExcludedWrongExperimentBatch,
  auditAutomationBenchBatchPlanSchema,
  automationBenchBatchPlanIdentity,
  automationBenchBatchPlanMatches,
  automationBenchCoordinatorBatchIndexes,
  activeAutomationBenchBatchRunIDs,
  executeRollingBatchChains,
  failureObservationReceipt,
  missingCompletedBatchProfileReceipts,
  reconcileAutomationBenchBatchCandidates,
  plannedAutomationBenchSlotState,
  rollingBatchChains,
  paperEvidenceChecks,
  normalizeTrajectory,
  renderTrajectorySVG,
  summarizeTranscriptUsage,
  type ProviderUsageRow,
  type AutomationBenchTrialLease,
} from "../../script/benchmark/external-agent/contract"
const settledExecution = {
  taskID: "task-1",
  stopBoundaries: [],
  occurrences: [
    {
      sessionID: "session-1",
      inputMessageID: "msg-1",
      agent: "orchestrator",
      preparedAt: 1,
      events: [{ status: { type: "idle" } }],
    },
  ],
}

describe("external agent benchmark contract", () => {
  const transcript = [
    {
      info: {
        id: "message-1",
        role: "assistant",
        agent: "base-developer",
        time: { created: 100, updated: 160 },
        tokens: { input: 10, output: 4, reasoning: 3, total: 17, cache: { read: 2, write: 1 } },
        cost: 0.01,
        billing: { status: "priced" },
      },
      parts: [
        {
          id: "tool-1",
          type: "tool",
          tool: "skill",
          state: { status: "completed", time: { start: 120, end: 130 } },
        },
      ],
    },
  ]

  test("reconciles a sanitized Provider diagnostic batch-receipt redaction chain", () => {
    const batchRunID = "367ae713-7598-4422-be04-37634d5e958a"
    const targetFileName = `batch-05-${batchRunID}-receipt.json`
    const failedSlot = { case_index: 21, profile: "base", run_id: "case-21", run_status: "failed", exit_code: 1 }
    const targetBytes = Buffer.from(
      JSON.stringify(
        {
          schema_version: 1,
          batch_run_id: batchRunID,
          batch_index: 5,
          status: "failed",
          wave_1: {
            eligible: [],
            launched: [
              { ...failedSlot, stderr_tail: '"set-cookie": "<redacted>", "x-codex-turn-state": "<redacted>"' },
            ],
          },
        },
        null,
        2,
      ) + "\n",
    )
    const afterSHA256 = crypto.createHash("sha256").update(targetBytes).digest("hex")
    expect(
      auditBatchReceiptRedaction({
        caseCount: 600,
        redactionFileName: `batch-05-${batchRunID}-redaction-receipt.json`,
        targetFileName,
        targetBytes,
        redactionReceipt: {
          schema_version: 1,
          kind: "automationbench_batch_receipt_secret_redaction",
          target: targetFileName,
          created_at: 1,
          reason: "provider_response_header_diagnostic_disclosure",
          redacted_labels: ["set-cookie", "x-codex-turn-state"],
          changed_stderr_tails: 1,
          before_sha256: "a".repeat(64),
          after_sha256: afterSHA256,
        },
      }),
    ).toEqual({ passed: true, target_sha256: afterSHA256, redacted_tail_count: 1, violations: [] })

    const prefixedTargetBytes = Buffer.from(
      JSON.stringify(
        {
          schema_version: 1,
          batch_run_id: batchRunID,
          batch_index: 5,
          status: "failed",
          wave_1: {
            eligible: [],
            launched: [
              {
                ...failedSlot,
                stderr_tail: '"not-set-cookie": "<redacted>", "prefix-x-codex-turn-state": "<redacted>"',
              },
            ],
          },
        },
        null,
        2,
      ) + "\n",
    )
    const prefixedAfterSHA256 = crypto.createHash("sha256").update(prefixedTargetBytes).digest("hex")
    expect(
      auditBatchReceiptRedaction({
        caseCount: 600,
        redactionFileName: `batch-05-${batchRunID}-redaction-receipt.json`,
        targetFileName,
        targetBytes: prefixedTargetBytes,
        redactionReceipt: {
          schema_version: 1,
          kind: "automationbench_batch_receipt_secret_redaction",
          target: targetFileName,
          created_at: 1,
          reason: "provider_response_header_diagnostic_disclosure",
          redacted_labels: ["set-cookie", "x-codex-turn-state"],
          changed_stderr_tails: 1,
          before_sha256: "a".repeat(64),
          after_sha256: prefixedAfterSHA256,
        },
      }).violations,
    ).toContain("redaction_exact_labels_missing")
  })

  test("binds formal batches to the repository's exact Bun runtime", () => {
    expect(auditBenchmarkBunRuntime("bun@1.3.14", "1.3.14")).toEqual({
      passed: true,
      expected_version: "1.3.14",
      actual_version: "1.3.14",
    })
  })

  test("extends the frozen first 50 cases to all 600 unique public cases", async () => {
    const directory = path.resolve(import.meta.dir, "../../script/benchmark/external-agent")
    const [baseBytes, extendedBytes] = await Promise.all([
      fs.readFile(path.join(directory, "automationbench-case-set.json")),
      fs.readFile(path.join(directory, "automationbench-case-set-600.json")),
    ])
    const base = JSON.parse(baseBytes.toString("utf8"))
    const extended = JSON.parse(extendedBytes.toString("utf8"))
    const identity = (item: Record<string, unknown>) => ({
      domain: item.domain,
      task: item.task,
      example_id: item.example_id,
      task_contract_sha256: item.task_contract_sha256,
      selection_rank_sha256: item.selection_rank_sha256,
      case_index: item.case_index,
      batch_index: item.batch_index,
    })

    expect({
      baseCount: base.selection.count,
      extendedCount: extended.selection.count,
      basePrefix: extended.cases.slice(0, 50).map(identity),
      base: base.cases.map(identity),
      uniqueTasks: new Set(extended.cases.map((item: { domain: string; task: string }) => `${item.domain}:${item.task}`)).size,
      firstAdded: { case_index: extended.cases[50].case_index, batch_index: extended.cases[50].batch_index },
      last: { case_index: extended.cases[599].case_index, batch_index: extended.cases[599].batch_index },
      quotas: extended.selection.domain_quotas,
      baseManifestSHA256: extended.selection.base_manifest_sha256,
    }).toEqual({
      baseCount: 50,
      extendedCount: 600,
      basePrefix: base.cases.map(identity),
      base: base.cases.map(identity),
      uniqueTasks: 600,
      firstAdded: { case_index: 51, batch_index: 11 },
      last: { case_index: 600, batch_index: 120 },
      quotas: { sales: 100, marketing: 100, operations: 100, support: 100, finance: 100, hr: 100 },
      baseManifestSHA256: crypto.createHash("sha256").update(baseBytes).digest("hex"),
    })
  })

  test("binds an independently sealed shell receipt to the assigned cohort", () => {
    const extendedSHA256 = "1".repeat(64)
    for (const caseIndex of [50, 51, 600]) {
      const base = caseIndex <= 50
      const range = { caseIndex, baseCount: 50, extendedCount: 600 }
      const sealedSHA256 = base ? AUTOMATIONBENCH_BASE_RESTRICTED_SHELL_SHA256 : extendedSHA256
      expect(automationBenchRestrictedShellSourceFile(range)).toBe(
        base ? "restricted-agent-shell-base.sh" : "restricted-agent-shell.sh",
      )
      expect(automationBenchRestrictedShellAuthority({ ...range, sealedSHA256, extendedSHA256 })).toMatchObject({
        passed: true,
        authority: base ? "base" : "extended",
        expected_sha256: sealedSHA256,
      })
    }
  })

  test("reduces exact assistant usage into the shared token contract", () => {
    expect(summarizeTranscriptUsage(transcript)).toEqual({
      input: 10,
      output: 4,
      reasoning: 3,
      cacheRead: 2,
      cacheWrite: 1,
      total: 17,
      costUSD: 0.01,
      pricedCalls: 1,
      unpricedCalls: 0,
      assistantMessages: 1,
    })
  })

  test("recomputes the Provider aggregate from preserved per-call ledger rows", () => {
    expect(
      summarizeProviderUsageRows([
        {
          id: "usage-1",
          occurred_at: 100,
          provider_id: "openai",
          model_id: "gpt-5.6-luna",
          purpose: "session",
          input_tokens: 10,
          output_tokens: 4,
          reasoning_tokens: 3,
          cache_read_tokens: 2,
          cache_write_tokens: 1,
          total_tokens: 20,
          cost_usd: 0.01,
          billing_status: "priced",
          session_id: "ses_one",
          agent_id: "implementation-engineer",
        },
      ]),
    ).toEqual({
      input: 10,
      output: 4,
      reasoning: 3,
      cacheRead: 2,
      cacheWrite: 1,
      total: 20,
      costUSD: 0.01,
      pricedCalls: 1,
      unpricedCalls: 0,
      assistantMessages: 0,
      modelCalls: 1,
    })
  })

  test("binds preserved Provider usage to the exact Luna Mission experiment model", () => {
    const rows: ProviderUsageRow[] = [
      {
        id: "usage-luna-mission",
        occurred_at: 100,
        provider_id: "openai",
        model_id: "gpt-5.6-luna",
        purpose: "session",
        input_tokens: 10,
        output_tokens: 4,
        reasoning_tokens: 3,
        cache_read_tokens: 2,
        cache_write_tokens: 1,
        total_tokens: 20,
        cost_usd: 0.01,
        billing_status: "priced",
        session_id: "ses_luna_mission",
        agent_id: "base-developer",
      },
    ]
    expect(providerUsageMatchesModel(rows, "openai/gpt-5.6-luna")).toEqual({
      passed: true,
      provider_id: "openai",
      model_id: "gpt-5.6-luna",
    })
  })

  test("recomputes attempted, successful, and failed benchmark calls before the sealed score event", () => {
    expect(
      summarizeBenchmarkToolEvents([
        { sequence: 1, kind: "tool", tool: "api_search" },
        { sequence: 2, kind: "tool_error", tool: "api_fetch" },
        { sequence: 3, kind: "score" },
        { sequence: 4, kind: "terminal_rejection" },
      ]),
    ).toEqual({ attempts: 2, succeeded: 1, failed: 1, scoreEvents: 1, scoreIndex: 2, sequenceValid: true })
  })

  test("changes the activity signature when benchmark world activity advances", () => {
    const base = { board: { launch_mode: "mission", tasks: [] }, transcript, trace: [], benchmarkEventCount: 1 }
    const observedSignature = benchmarkActivitySignature({ ...base, benchmarkEventCount: 2 })
    expect(
      advanceBenchmarkActivityWindow({
        now: 100,
        currentDeadline: 100,
        inactivityMs: 500,
        previousSignature: benchmarkActivitySignature(base),
        observedSignature,
      }),
    ).toEqual({ changed: true, signature: observedSignature, deadline: 600 })
  })

  test("renews inactivity when a durable observation changes at the old deadline", () => {
    expect(
      advanceBenchmarkActivityWindow({
        now: 11_000,
        currentDeadline: 11_000,
        inactivityMs: 10_000,
        previousSignature: "before",
        observedSignature: "after",
      }),
    ).toEqual({ changed: true, signature: "after", deadline: 21_000 })
    expect(
      advanceBenchmarkActivityWindow({
        now: 11_000,
        currentDeadline: 11_000,
        inactivityMs: 10_000,
        previousSignature: "same",
        observedSignature: "same",
      }),
    ).toEqual({ changed: false, signature: "same", deadline: 11_000 })
  })

  test("extends inactivity through the earliest durable scheduled wake promise", () => {
    const scheduledWakes = [
      {
        id: "automation-early",
        target: { scope: "session" as const, sessionID: "mission-session" },
        nextRun: 21_000,
        leaseUntil: 0,
        state: "scheduled" as const,
        claim: null,
      },
      {
        id: "automation-later",
        target: { scope: "task" as const, taskID: "task-1" },
        nextRun: 41_000,
        leaseUntil: 0,
        state: "scheduled" as const,
        claim: null,
      },
    ]
    const leasedWake = {
      ...scheduledWakes[0]!,
      state: "leased" as const,
      leaseUntil: 12_000,
      claim: {
        leaseID: "lease-a",
        ownerOccurrenceID: "automation-attempt-a",
        activatedAt: 11_000,
      },
    }
    expect(
      benchmarkInactivityDeadline({
        now: 1_000,
        currentDeadline: 11_000,
        inactivityMs: 10_000,
        scheduledWakes,
      }),
    ).toBe(31_000)
    expect(
      benchmarkInactivityDeadline({
        now: 1_000,
        currentDeadline: 11_000,
        inactivityMs: 10_000,
        scheduledWakes: [leasedWake],
      }),
    ).toBe(11_000)
    expect(
      benchmarkInactivityDeadline({
        now: 22_000,
        currentDeadline: 32_000,
        inactivityMs: 10_000,
        scheduledWakes,
      }),
    ).toBe(32_000)
    expect(
      benchmarkInactivityDeadline({
        now: 22_000,
        currentDeadline: 32_000,
        inactivityMs: 10_000,
        scheduledWakes: [scheduledWakes[1]!],
      }),
    ).toBe(51_000)
    expect(
      advanceBenchmarkActivityWindow({
        now: 100,
        currentDeadline: 100,
        inactivityMs: 500,
        previousSignature: benchmarkActivitySignature({
          board: { launch_mode: "mission", tasks: [] },
          transcript,
          trace: [],
          benchmarkEventCount: 1,
          scheduledWakes: [scheduledWakes[0]!],
        }),
        observedSignature: benchmarkActivitySignature({
          board: { launch_mode: "mission", tasks: [] },
          transcript,
          trace: [],
          benchmarkEventCount: 1,
          scheduledWakes: [leasedWake],
        }),
      }),
    ).toMatchObject({ changed: true, deadline: 600 })
    expect(
      benchmarkActivitySignature({
        board: { launch_mode: "mission", tasks: [] },
        transcript,
        trace: [],
        benchmarkEventCount: 1,
        scheduledWakes: [leasedWake],
      }),
    ).toBe(
      benchmarkActivitySignature({
        board: { launch_mode: "mission", tasks: [] },
        transcript,
        trace: [],
        benchmarkEventCount: 1,
        scheduledWakes: [{ ...leasedWake, leaseUntil: 42_000 }],
      }),
    )
    expect(
      advanceBenchmarkActivityWindow({
        now: 100,
        currentDeadline: 100,
        inactivityMs: 500,
        previousSignature: benchmarkActivitySignature({
          board: { launch_mode: "mission", tasks: [] },
          transcript,
          trace: [],
          benchmarkEventCount: 1,
          scheduledWakes: [leasedWake],
        }),
        observedSignature: benchmarkActivitySignature({
          board: { launch_mode: "mission", tasks: [] },
          transcript,
          trace: [],
          benchmarkEventCount: 1,
          scheduledWakes: [
            {
              ...leasedWake,
              leaseUntil: 42_000,
              claim: {
                leaseID: "lease-b",
                ownerOccurrenceID: "automation-attempt-b",
                activatedAt: 41_000,
              },
            },
          ],
        }),
      }),
    ).toMatchObject({ changed: true, deadline: 600 })
  })

  test("assigns every run an immutable timestamp and run identity key", () => {
    expect(benchmarkRunKey(Date.UTC(2026, 7, 20, 6, 7, 8), "run-a")).toBe("2026-08-20T06-07-08.000Z-run-a")
    expect(benchmarkRunKey(Date.UTC(2026, 7, 20, 6, 7, 8), "run-b")).toBe("2026-08-20T06-07-08.000Z-run-b")
  })

  test("projects the localhost tool capability without a project-side credential", () => {
    expect(automationBenchToolConfig("/run/opencorvus-bench/case-1.sock")).toEqual({
      socket_path: "/run/opencorvus-bench/case-1.sock",
    })
  })

  test("maps the stock single-model prompt onto the uncapped OpenCorvus harness contract", () => {
    const mapped = automationBenchHarnessRequest([
      {
        role: "system",
        content:
          "Execute  the requested task. You have a budget of ~50 tool-using turns — favor parallel tool calls and avoid duplicate searches. Keep  records exact.\n  code = '  exact  '",
      },
      { role: "user", content: "  Update the simulated business state.  " },
    ])
    expect(mapped).toContain(
      "OpenCorvus is the evaluated multi-Agent harness. Tool, model, Agent, retry, and concurrent call counts are measured without a stock single-model turn budget.",
    )
    expect(mapped).toContain(
      "Mission is the real intake coordinator for this run. Delegate the complete business workflow to child Task work owned by the held Expert Squad",
    )
    expect(mapped).toContain(
      "The SYSTEM/USER block defines the benchmark outcome. Mission must assign every requested effect across the complete child-Task set",
    )
    expect(mapped).toContain(
      "The full block remains authority context and does not make one child duplicate effects explicitly assigned to a sibling Task",
    )
    expect(mapped).toContain("SYSTEM:\nExecute  the requested task. Keep  records exact.\n  code = '  exact  '")
    expect(mapped).toContain("USER:\n  Update the simulated business state.  ")
  })

  test("accepts a trajectory whose tools stay inside the projected benchmark capability", () => {
    expect(
      auditBenchmarkIsolation([{ parts: [{ type: "tool", output: "Used http://127.0.0.1:43123/v1/search" }] }], {
        protectedPaths: ["C:/protected/automationbench"],
        forbiddenMarkers: ["/admin/score"],
      }),
    ).toEqual({ passed: true, violations: [] })
  })

  test("detects protected Windows paths and credential leaves inside nested escaped text", () => {
    expect(
      auditBenchmarkIsolation(
        [{ parts: [{ output: JSON.stringify({ text: "C:\\protected\\automationbench\\data.py" }) }] }],
        { protectedPaths: ["C:\\protected\\automationbench"], forbiddenMarkers: [] },
      ),
    ).toEqual({ passed: false, violations: ["protected_path_1"] })
    expect(
      auditBenchmarkIsolation([{ text: "nested provider-secret-value marker" }], {
        protectedPaths: [],
        forbiddenMarkers: [],
        protectedSecrets: [{ label: "source_auth_secret_1", value: "provider-secret-value" }],
      }),
    ).toEqual({ passed: false, violations: ["protected_secret:source_auth_secret_1"] })
  })

  test("accepts a paper run only when its exact evidence checks converge", () => {
    expect(evidenceFileSetMatches(["result.json", "trace.json"], ["trace.json", "result.json"])).toBe(true)
    expect(
      paperEvidenceChecks({
        manifestVerified: true,
        providerLedgerVerified: true,
        profileVerified: true,
        isolationVerified: true,
        benchmarkIdentityVerified: true,
        rawEvidenceVerified: true,
      }),
    ).toEqual({ passed: true, failed: [] })
  })

  test("permanently invalidates cleanup, seal, and post-seal redaction evidence", () => {
    expect(permanentRunInvalidation(["cleanup-failure.json"], {})).toEqual({ invalid: true, reason: "cleanup_failure" })
    expect(permanentRunInvalidation(["evidence-seal-failure.json"], {})).toEqual({
      invalid: true,
      reason: "evidence_seal_failure",
    })
    expect(permanentRunInvalidation(["redaction-receipt-2.json"], {})).toEqual({
      invalid: true,
      reason: "post_seal_secret_redaction",
    })
  })

  test("scores a clean naturally inactive Mission only after its assistant settled without a Provider error", () => {
    const missionRecord = {
      missionID: "mission-natural",
      sessionID: "session-natural",
      interruptible: false,
      tasks: [],
    }
    const missionStatus = {
      missionID: "mission-natural",
      sessionID: "session-natural",
      status: "inactive" as const,
      tasks: [],
    }
    const settled = [
      {
        info: { id: "message-natural-user", sessionID: "session-natural", role: "user", time: { created: 1 } },
        parts: [{ type: "text", text: "Coordinate the benchmark." }],
      },
      {
        info: {
          id: "message-natural",
          sessionID: "session-natural",
          role: "assistant",
          parentID: "message-natural-user",
          time: { created: 2, completed: 3 },
          finish: "stop",
        },
        parts: [],
      },
    ]
    expect(
      auditMissionOutcome({ missionRecord, missionStatus, missionTranscript: settled, taskTranscripts: [] }),
    ).toMatchObject({ scored_terminal: true, mission_assistant_healthy: true, child_task_count: 0 })

    const providerError = [
      settled[0],
      {
        ...settled[1],
        info: { ...settled[1].info, error: { name: "APIError", message: "provider failed" } },
      },
    ]
    expect(
      auditMissionOutcome({ missionRecord, missionStatus, missionTranscript: providerError, taskTranscripts: [] }),
    ).toMatchObject({ scored_terminal: false, mission_assistant_healthy: false })
    const unansweredSchedulerWake = [
      ...settled,
      {
        info: { id: "message-scheduler-wake", sessionID: "session-natural", role: "user", time: { created: 4 } },
        parts: [{ type: "text", text: "Child Task reached terminal state." }],
      },
    ]
    expect(
      auditMissionOutcome({
        missionRecord,
        missionStatus,
        missionTranscript: unansweredSchedulerWake,
        taskTranscripts: [],
      }),
    ).toMatchObject({
      scored_terminal: false,
      mission_assistant_replies_to_latest_user: false,
    })

    expect(
      auditMissionOutcome({
        missionRecord: { ...missionRecord, tasks: [{ id: "task-finished", activityStatus: "inactive" }] },
        missionStatus: {
          ...missionStatus,
          tasks: [
            {
              taskID: "task-finished",
              status: "inactive",
              executionProjection: { ...settledExecution, taskID: "task-finished" },
            },
          ],
        },
        missionTranscript: settled,
        taskTranscripts: [
          {
            task_id: "task-finished",
            lifecycle_status: "inactive",
            transcript: [
              {
                info: { id: "message-task-finished", sessionID: "session-1", role: "assistant" },
                parts: [{ type: "text", text: "The requested work is complete." }],
              },
            ],
          },
        ],
      }),
    ).toMatchObject({
      scored_terminal: true,
      mission_completed: false,
      child_tasks: [{ task_id: "task-finished", outcome: "completed" }],
    })
  })

  test("rebuilds exact Mission and multi-Task lineage from the sealed relational snapshot", () => {
    const missionTranscript = [
      {
        info: {
          id: "message-mission",
          sessionID: "session-mission",
          role: "assistant",
          time: { created: 1, completed: 2 },
        },
        parts: [],
      },
    ]
    const taskTranscripts = [
      {
        task_id: "task-a",
        transcript: [
          {
            info: { id: "message-a", sessionID: "session-a", role: "assistant", time: { created: 3, completed: 4 } },
            parts: [],
          },
        ],
      },
      {
        task_id: "task-b",
        transcript: [
          {
            info: { id: "message-b", sessionID: "session-b", role: "assistant", time: { created: 2, completed: 5 } },
            parts: [],
          },
        ],
      },
    ]
    const snapshot = {
      mission_id: "mission-1",
      mission_session_id: "session-mission",
      task_ids: ["task-a", "task-b"],
      missing_tables: [],
      rows: {
        session: [
          {
            id: "session-mission",
            project_id: "project-a",
            kind: "mission",
            parent_id: null,
            metadata: JSON.stringify({ mission: { id: "mission-1", productPillar: "work" } }),
          },
          { id: "session-a", project_id: "project-a", kind: "root", parent_id: null, metadata: null },
          { id: "session-b", project_id: "project-a", kind: "root", parent_id: null, metadata: null },
        ],
        engine_task: [
          {
            id: "task-a",
            session_id: "session-a",
            project_id: "project-a",
            source: "mission",
            product_pillar: "work",
            metadata: JSON.stringify({ actor: "mission", mission: { id: "mission-1", session_id: "session-mission" } }),
          },
          {
            id: "task-b",
            session_id: "session-b",
            project_id: "project-a",
            source: "mission",
            product_pillar: "work",
            metadata: JSON.stringify({ actor: "mission", mission: { id: "mission-1", session_id: "session-mission" } }),
          },
        ],
        message: [
          { id: "message-mission", session_id: "session-mission", role: "assistant" },
          { id: "message-a", session_id: "session-a", role: "assistant" },
          { id: "message-b", session_id: "session-b", role: "assistant" },
        ],
        benchmark_transcript_surface: [
          {
            surface: "mission",
            owner_id: "mission-1",
            message_id: "message-mission",
            session_id: "session-mission",
            role: "assistant",
          },
          { surface: "task", owner_id: "task-a", message_id: "message-a", session_id: "session-a", role: "assistant" },
          { surface: "task", owner_id: "task-b", message_id: "message-b", session_id: "session-b", role: "assistant" },
        ],
        protocol_inbox: [],
        protocol_delivery_receipt: [],
        provider_usage_event: [
          {
            id: "usage-1",
            occurred_at: 6,
            provider_id: "openai",
            model_id: "gpt-5.6-luna",
            purpose: "session",
            input_tokens: 10,
            output_tokens: 5,
            reasoning_tokens: 2,
            cache_read_tokens: 0,
            cache_write_tokens: 0,
            total_tokens: 17,
            cost_usd: 0,
            billing_status: "unpriced",
            session_id: "session-a",
            agent_id: "base-developer",
          },
          {
            id: "usage-mission",
            occurred_at: 6,
            provider_id: "openai",
            model_id: "gpt-5.6-luna",
            purpose: "session",
            input_tokens: 8,
            output_tokens: 4,
            reasoning_tokens: 1,
            cache_read_tokens: 0,
            cache_write_tokens: 0,
            total_tokens: 13,
            cost_usd: 0,
            billing_status: "unpriced",
            session_id: "session-mission",
            agent_id: "mission",
          },
          {
            id: "usage-helper",
            occurred_at: 7,
            provider_id: "openai",
            model_id: "gpt-5.6-luna",
            purpose: "vcs-commit-message",
            input_tokens: 3,
            output_tokens: 1,
            reasoning_tokens: 0,
            cache_read_tokens: 0,
            cache_write_tokens: 0,
            total_tokens: 4,
            cost_usd: 0,
            billing_status: "unpriced",
            session_id: null,
            agent_id: null,
          },
        ],
      },
    }
    expect(
      auditMissionEvidenceLineage({
        snapshot,
        missionID: "mission-1",
        missionSessionID: "session-mission",
        taskIDs: ["task-a", "task-b"],
        missionTranscript,
        taskTranscripts,
        flattenedTaskTranscript: [taskTranscripts[1].transcript[0], taskTranscripts[0].transcript[0]],
      }),
    ).toMatchObject({
      passed: true,
      task_transcript_flatten_matches: true,
      pending_mission_scheduler_inbox_ids: [],
    })
    expect(
      auditMissionEvidenceCollections({
        snapshot,
        missionSessionID: "session-mission",
        taskIDs: ["task-a", "task-b"],
        taskBoards: snapshot.rows.engine_task.map((row) => ({
          task_id: row.id,
          board: {
            task: { id: row.id, sessionID: row.session_id, projectID: row.project_id },
            executionProjection: {
              taskID: row.id,
              occurrences: [
                {
                  sessionID: row.session_id,
                  inputMessageID: "input-" + row.id,
                  events: [{ status: { type: "terminal" } }],
                },
              ],
            },
            interactions: [],
          },
        })),
        taskInteractions: [
          { task_id: "task-a", interactions: [] },
          { task_id: "task-b", interactions: [] },
        ],
        flattenedInteractions: [],
        resultInteractions: [],
        providerLedger: [
          {
            id: "usage-1",
            occurred_at: 6,
            provider_id: "openai",
            model_id: "gpt-5.6-luna",
            purpose: "session",
            input_tokens: 10,
            output_tokens: 5,
            reasoning_tokens: 2,
            cache_read_tokens: 0,
            cache_write_tokens: 0,
            total_tokens: 17,
            cost_usd: 0,
            billing_status: "unpriced",
            session_id: "session-a",
            agent_id: "base-developer",
          },
          {
            id: "usage-mission",
            occurred_at: 6,
            provider_id: "openai",
            model_id: "gpt-5.6-luna",
            purpose: "session",
            input_tokens: 8,
            output_tokens: 4,
            reasoning_tokens: 1,
            cache_read_tokens: 0,
            cache_write_tokens: 0,
            total_tokens: 13,
            cost_usd: 0,
            billing_status: "unpriced",
            session_id: "session-mission",
            agent_id: "mission",
          },
          {
            id: "usage-helper",
            occurred_at: 7,
            provider_id: "openai",
            model_id: "gpt-5.6-luna",
            purpose: "vcs-commit-message",
            input_tokens: 3,
            output_tokens: 1,
            reasoning_tokens: 0,
            cache_read_tokens: 0,
            cache_write_tokens: 0,
            total_tokens: 4,
            cost_usd: 0,
            billing_status: "unpriced",
            session_id: null,
            agent_id: null,
          },
        ],
        taskTrace: [{ sessionID: "session-a", kind: "llm_request", ts: 6 }],
      }),
    ).toMatchObject({
      passed: true,
      interactions_match: true,
      provider_ledger_snapshot_matches: true,
      provider_ledger_session_lineage_matches: true,
      task_provider_usage_trace_coverage_matches: true,
    })
  })

  test("reconciles Mission child-board infrastructure incidents for zero and multiple Tasks", () => {
    const emptySnapshot = { rows: { engine_artifact: [] } }
    expect(
      auditTaskInfrastructureIncidents({
        snapshot: emptySnapshot,
        board: { launch_mode: "mission", tasks: [] },
      }),
    ).toMatchObject({ passed: true, sources_agree: true, incidents: [] })
    const snapshot = {
      rows: { engine_artifact: [{ id: "incident-1", kind: "task-infrastructure-error", payload: "{}" }] },
    }
    const board = {
      launch_mode: "mission",
      tasks: [
        { task_id: "task-a", board: { processIncidents: [{ id: "incident-1", source: "infrastructure" }] } },
        { task_id: "task-b", board: { processIncidents: [] } },
      ],
    }
    expect(auditTaskInfrastructureIncidents({ snapshot, board })).toMatchObject({
      passed: false,
      sources_agree: true,
      violations: ["task_infrastructure_error:1"],
    })
  })

  test("passes the experimental Skill projection only for exact profile owners", () => {
    const matrix = (grants: Record<string, { effective: boolean; enabled: boolean | null; reason?: string }>) => ({
      active_profile: "base",
      projection_hash: "hash",
      skills: [
        {
          ref: "default/skill/automationbench-api",
          name: "automationbench-api",
          location: "/project/.opencorvus/skill/automationbench-api/SKILL.md",
          projection_source: "default",
        },
      ],
      agents: [
        { agent_id: "orchestrator", base_role: "orchestrator", skill_mountable: true, skill_tool_available: true },
        { agent_id: "base-planner", base_role: "delegated-worker", skill_mountable: true, skill_tool_available: true },
        { agent_id: "base-developer", base_role: "build", skill_mountable: true, skill_tool_available: true },
        { agent_id: "base-tester", base_role: "delegated-worker", skill_mountable: true, skill_tool_available: true },
        { agent_id: "base-researcher", base_role: "explore", skill_mountable: false, skill_tool_available: false },
      ],
      matrix: Object.entries(grants).map(([agent_id, grant]) => ({
        agent_id,
        grants: [{ ref: "default/skill/automationbench-api", ...grant }],
      })),
    })
    const mounted = {
      orchestrator: { effective: true, enabled: true },
      "base-planner": { effective: true, enabled: true },
      "base-developer": { effective: true, enabled: true },
      "base-tester": { effective: true, enabled: true },
    }
    expect(
      auditSkillProjection({
        profile: "base",
        matrix: matrix(mounted),
        expectedLocation: "/project/.opencorvus/skill/automationbench-api/SKILL.md",
      }),
    ).toMatchObject({
      passed: true,
      mounted_agents: ["base-developer", "base-planner", "base-tester", "orchestrator"],
      unmountable_agents: [
        { agent_id: "base-researcher", base_role: "explore", reason: "profile_role_not_skill_owner" },
      ],
      violations: [],
    })

    // The first five-case wave seeded `.opencorvus/skill/` and declared `skill.enabled` without
    // mounting anything, so every projected worker searched an empty Skill surface.
    expect(
      auditSkillProjection({
        profile: "base",
        matrix: matrix({
          orchestrator: { effective: false, enabled: null },
          "base-planner": { effective: false, enabled: null },
          "base-developer": { effective: false, enabled: null },
          "base-tester": { effective: false, enabled: null },
        }),
      }),
    ).toMatchObject({
      passed: false,
      mounted_agents: [],
      violations: [
        "not_effective:orchestrator",
        "not_effective:base-planner",
        "not_effective:base-developer",
        "not_effective:base-tester",
        "no_agent_mounted",
      ],
    })

    expect(
      auditSkillProjection({
        profile: "base",
        matrix: matrix({ ...mounted, "base-tester": { effective: true, enabled: false, reason: "permission_denied" } }),
      }).violations,
    ).toEqual(["not_enabled:base-tester:permission_denied"])

    const physicallyUnavailable = matrix(mounted)
    physicallyUnavailable.agents = physicallyUnavailable.agents.map((agent) =>
      agent.agent_id === "base-tester" ? { ...agent, skill_mountable: false, skill_tool_available: false } : agent,
    )
    expect(auditSkillProjection({ profile: "base", matrix: physicallyUnavailable })).toMatchObject({
      passed: false,
      violations: ["required_agent_not_mountable:base-tester"],
    })
  })

  const infrastructureArtifact = (id: string, gateReason: string) => ({
    id,
    kind: "task-infrastructure-error",
    label: "task-control",
    payload: JSON.stringify({
      component: "task-control",
      operation: "surface-operator-gated-ingress",
      reason: `Task-root ingress ing_${id} rests in host_fault (${gateReason})`,
      context: { ingressID: `ing_${id}`, state: "host_fault", gateReason },
    }),
  })
  const boardIncident = (id: string) => ({ id, source: "infrastructure", errorName: "InfrastructureError" })
  const snapshotOf = (...artifacts: unknown[]) => ({ rows: { engine_artifact: artifacts } })
  const boardOf = (...incidents: unknown[]) => ({ processIncidents: incidents })

  test("accepts a run only when the Host recorded no task infrastructure error", () => {
    expect(
      auditTaskInfrastructureIncidents({
        snapshot: snapshotOf({ id: "art_ok", kind: "expert_output" }),
        board: boardOf({ id: "inc_stream", source: "stream" }),
      }),
    ).toMatchObject({ passed: true, violations: [], missing_sources: [], sources_agree: true })
  })

  test("rejects a run whose relational snapshot holds a host_fault ingress artifact", () => {
    // The exact shape that scored as an ordinary run: the Task-root ingress rests
    // in `host_fault`, no Tool ever returned an `infrastructure_failure`, so the
    // transcript-side audit sees a clean Task.
    const audit = auditTaskInfrastructureIncidents({
      snapshot: snapshotOf(
        infrastructureArtifact("art_one", "decision_ambiguous"),
        infrastructureArtifact("art_two", "decision_ambiguous"),
      ),
      board: boardOf(boardIncident("art_one"), boardIncident("art_two")),
    })
    expect(audit.passed).toBe(false)
    expect(audit.violations).toEqual(["task_infrastructure_error:2"])
    expect(audit.counts_by_reason).toEqual({ "surface-operator-gated-ingress|decision_ambiguous": 2 })
    expect(audit.incidents.map((item) => item.id)).toEqual(["art_one", "art_two"])
    expect(auditTaskOutcome("inactive", [])).toMatchObject({ outcome: "invalid_terminal" })
  })

  test("rejects a run on the terminal board alone when no relational snapshot was sealed", () => {
    const audit = auditTaskInfrastructureIncidents({ board: boardOf(boardIncident("art_one")) })
    expect(audit.passed).toBe(false)
    expect(audit.missing_sources).toEqual(["runtime_database_snapshot"])
    expect(audit.violations).toContain("task_infrastructure_error:1")
  })

  test("fails closed when neither Host record is readable", () => {
    expect(auditTaskInfrastructureIncidents({})).toMatchObject({
      passed: false,
      violations: ["no_host_record_available"],
    })
  })

  test("rejects a run whose two Host records disagree about the incident set", () => {
    const audit = auditTaskInfrastructureIncidents({
      snapshot: snapshotOf(infrastructureArtifact("art_one", "decision_ambiguous")),
      board: boardOf(),
    })
    expect(audit.passed).toBe(false)
    expect(audit.sources_agree).toBe(false)
    expect(audit.violations).toEqual(["source_disagreement", "task_infrastructure_error:1"])
  })

  test("prices the tokens a Session re-sent because an earlier block was rewritten", () => {
    const block = (label: string, sha: string, tokens: number) => ({
      kind: label.startsWith("system") ? "system" : label === "tools" ? "tools" : "message",
      index: 0,
      label,
      chars: tokens * 4,
      tokensEst: tokens,
      sha256: sha,
    })
    // Two calls in one Session. The second rewrote `system[1]` — the live state
    // block — so the four message blocks behind it are re-sent unchanged. That
    // is the measured Orchestrator shape, and the whole point of the metric.
    const call = (liveStateSha: string) => ({
      blocks: [
        block("tools", "aaaa", 100),
        block("system[0]", "bbbb", 50),
        block("system[1]", liveStateSha, 30),
        block("message[0]:user", "cccc", 10),
        block("message[1]:assistant", "dddd", 10),
      ],
      systemBlocks: 2,
      messageBlocks: 2,
      toolCount: 1,
      toolNames: ["read"],
      totalChars: 800,
      totalTokensEst: 200,
      physicalSystem: { chars: 40, tokensEst: 10, sha256: liveStateSha },
      compositionSha256: liveStateSha,
    })
    const trace = [
      { kind: "llm_request", sessionID: "ses_a", payload: { promptComposition: call("t0") } },
      { kind: "llm_request", sessionID: "ses_a", payload: { promptComposition: call("t1") } },
      { kind: "agent_turn", sessionID: "ses_a", payload: {} },
    ]

    const analysis = analyzePromptComposition(trace)
    expect(analysis.calls).toBe(2)
    const session = analysis.sessions[0]!
    expect(session.session_id).toBe("ses_a")
    // Call two keeps tools + system[0] and loses everything from system[1] on.
    expect(session.first_divergent_labels).toEqual({ "system[1]": 1 })
    expect(session.physical_system_changes).toBe(1)
    expect(session.append_only_calls).toBe(0)
    // The two message blocks never changed and were paid for twice.
    expect(session.resent_prefix_tokens_est).toBe(20)
    expect(analysis.resent_prefix_tokens_est).toBe(20)
  })

  test("charges nothing as re-sent when a Session only appends", () => {
    const base = (labels: string[]) => ({
      blocks: labels.map((label, index) => ({
        kind: "message" as const,
        index,
        label,
        chars: 40,
        tokensEst: 10,
        sha256: label,
      })),
      systemBlocks: 0,
      messageBlocks: labels.length,
      toolCount: 0,
      toolNames: [],
      totalChars: labels.length * 40,
      totalTokensEst: labels.length * 10,
      compositionSha256: labels.join(""),
    })
    const analysis = analyzePromptComposition([
      { kind: "llm_request", sessionID: "ses_b", payload: { promptComposition: base(["a", "b"]) } },
      { kind: "llm_request", sessionID: "ses_b", payload: { promptComposition: base(["a", "b", "c"]) } },
    ])
    expect(analysis.sessions[0]!.append_only_calls).toBe(1)
    expect(analysis.resent_prefix_tokens_est).toBe(0)
    // First call has no predecessor, so all 20 of its tokens count as divergent;
    // the second call keeps 20 and adds 10. 20 stable against 30 divergent.
    expect(analysis.stable_prefix_share).toBeCloseTo(0.4, 5)
  })

  test("accepts a zero-child Mission with ledger usage and no Task-bound trace", () => {
    const missionUsage: ProviderUsageRow = {
      id: "usage-mission-only",
      occurred_at: 1,
      provider_id: "openai",
      model_id: "gpt-5.6-luna",
      purpose: "session",
      input_tokens: 10,
      output_tokens: 3,
      reasoning_tokens: 1,
      cache_read_tokens: 0,
      cache_write_tokens: 0,
      total_tokens: 14,
      cost_usd: 0,
      billing_status: "unpriced",
      session_id: "session-mission",
      agent_id: "mission",
    }
    expect(
      auditTaskBoundPromptCompositionCoverage({
        traceEvents: [],
        providerRows: [missionUsage],
        missionSessionID: "session-mission",
      }),
    ).toMatchObject({
      passed: true,
      mission_usage_rows: 1,
      task_usage_rows: 0,
      request_events: 0,
      violations: [],
    })
  })

  test("audits a failed Task Provider attempt from its fingerprinted request even without usage", () => {
    const promptComposition = {
      blocks: [],
      systemBlocks: 0,
      messageBlocks: 0,
      toolCount: 0,
      toolNames: [],
      totalChars: 0,
      totalTokensEst: 0,
      compositionSha256: "failed-task-attempt",
    }
    expect(
      auditTaskBoundPromptCompositionCoverage({
        traceEvents: [
          {
            kind: "llm_request",
            sessionID: "session-task",
            agentName: "base-developer",
            payload: { promptComposition },
          },
        ],
        providerRows: [],
        missionSessionID: "session-mission",
      }),
    ).toMatchObject({
      passed: true,
      task_usage_rows: 0,
      request_events: 1,
      fingerprinted_events: 1,
      request_attempts_without_usage: 1,
      violations: [],
    })
  })

  test("attributes the fingerprinted request to its session among unrelated events", () => {
    const promptComposition = fingerprintPromptComposition({
      system: ["Retain this request"], messages: [{ role: "user", content: "Evaluate the evidence" }], toolPayloads: [],
    })
    const request = { kind: "llm_request", sessionID: "ses_retained", requestID: "request_c", payload: { promptComposition } }
    const analysis = analyzePromptComposition([
      { kind: "agent_turn", sessionID: "ses_c", payload: {} }, {},
      { kind: "llm_request", sessionID: "ses_c", payload: {} }, request,
    ])
    expect(analysis.sessions).toEqual([{
      session_id: request.sessionID, calls: 1, stable_prefix_tokens_est: 0,
      divergent_tokens_est: promptComposition.totalTokensEst, resent_prefix_tokens_est: 0,
      stable_prefix_share: 0, append_only_calls: 0, physical_system_changes: 0, first_divergent_labels: {},
    }])
    expect(analysis).toMatchObject({ calls: 1, divergent_tokens_est: promptComposition.totalTokensEst, stable_prefix_share: 0 })
  })


  test("accepts prompt-composition evidence when every usage-bearing call has a fingerprinted request attempt", () => {
    const promptComposition = {
      blocks: [],
      systemBlocks: 0,
      messageBlocks: 0,
      toolCount: 0,
      toolNames: [],
      totalChars: 0,
      totalTokensEst: 0,
      compositionSha256: "receipt",
    }
    const trace = [
      { kind: "llm_request", sessionID: "ses_a", agentName: "base-developer", payload: { promptComposition } },
      { kind: "llm_request", sessionID: "ses_a", agentName: "base-developer", payload: { promptComposition } },
    ]
    const usage = [
      { id: "pvu_1", purpose: "session", session_id: "ses_a", agent_id: "base-developer" },
      { id: "pvu_2", purpose: "session", session_id: "ses_a", agent_id: "base-developer" },
      { id: "pvu_3", purpose: "summary", session_id: null, agent_id: null },
    ] as ProviderUsageRow[]
    expect(auditPromptCompositionCoverage(trace, usage)).toEqual({
      passed: true,
      request_events: 2,
      fingerprinted_events: 2,
      session_usage_rows: 2,
      request_attempts_without_usage: 0,
      violations: [],
    })
  })

  test("preserves failed request attempts that have fingerprints but no usage row", () => {
    const promptComposition = {
      blocks: [],
      systemBlocks: 0,
      messageBlocks: 0,
      toolCount: 0,
      toolNames: [],
      totalChars: 0,
      totalTokensEst: 0,
      compositionSha256: "failed-attempt-receipt",
    }
    const trace = [
      { kind: "llm_request", sessionID: "ses_a", agentName: "base-tester", payload: { promptComposition } },
      { kind: "llm_request", sessionID: "ses_a", agentName: "base-tester", payload: { promptComposition } },
    ]
    const usage = [
      { id: "pvu_success", purpose: "session", session_id: "ses_a", agent_id: "base-tester" },
    ] as ProviderUsageRow[]
    expect(auditPromptCompositionCoverage(trace, usage)).toEqual({
      passed: true,
      request_events: 2,
      fingerprinted_events: 2,
      session_usage_rows: 1,
      request_attempts_without_usage: 1,
      violations: [],
    })
  })

  test("returns explicit violations when usage has no attributed fingerprinted request", () => {
    const audit = auditPromptCompositionCoverage(
      [{ kind: "llm_request", sessionID: "ses_a", agentName: "base-planner", payload: {} }],
      [
        { id: "pvu_uncovered", purpose: "session", session_id: "ses_b", agent_id: "base-developer" },
      ] as ProviderUsageRow[],
    )
    expect(audit).toMatchObject({
      passed: false,
      request_events: 1,
      fingerprinted_events: 0,
      session_usage_rows: 1,
      request_attempts_without_usage: 1,
      violations: ["missing_fingerprints:1", "usage_without_request_attempt:ses_b:base-developer:1:0"],
    })
  })

  test("accepts a sealed Skill receipt only when result.json and skill-projection.json both carry it", async () => {
    const matrix = {
      active_profile: "advanced",
      projection_hash: "hash",
      skills: [
        {
          ref: "default/skill/automationbench-api",
          name: "automationbench-api",
          location: "/project/.opencorvus/skill/automationbench-api/SKILL.md",
          projection_source: "default",
        },
      ],
      agents: [
        {
          agent_id: "orchestrator",
          base_role: "orchestrator",
          skill_mountable: true,
          skill_tool_available: true,
        },
        {
          agent_id: "requirement-engineer",
          base_role: "requirements",
          skill_mountable: true,
          skill_tool_available: true,
        },
        {
          agent_id: "solution-architect",
          base_role: "architect",
          skill_mountable: true,
          skill_tool_available: true,
        },
        {
          agent_id: "implementation-engineer",
          base_role: "build",
          skill_mountable: true,
          skill_tool_available: true,
        },
        {
          agent_id: "test-engineer",
          base_role: "delegated-worker",
          skill_mountable: true,
          skill_tool_available: true,
        },
        {
          agent_id: "source-investigator",
          base_role: "delegated-worker",
          skill_mountable: true,
          skill_tool_available: true,
        },
      ],
      matrix: [
        {
          agent_id: "orchestrator",
          grants: [{ ref: "default/skill/automationbench-api", effective: true, enabled: true }],
        },
        {
          agent_id: "requirement-engineer",
          grants: [{ ref: "default/skill/automationbench-api", effective: true, enabled: true }],
        },
        {
          agent_id: "solution-architect",
          grants: [{ ref: "default/skill/automationbench-api", effective: true, enabled: true }],
        },
        {
          agent_id: "source-investigator",
          grants: [{ ref: "default/skill/automationbench-api", effective: true, enabled: true }],
        },
        {
          agent_id: "implementation-engineer",
          grants: [{ ref: "default/skill/automationbench-api", effective: true, enabled: true }],
        },
        {
          agent_id: "test-engineer",
          grants: [{ ref: "default/skill/automationbench-api", effective: true, enabled: true }],
        },
      ],
    }
    const transcript = [
      ...["orchestrator", "requirement-engineer", "solution-architect", "source-investigator"].map((agent) => ({
        info: { agent, role: "assistant", sessionID: `ses_${agent}` },
        parts: [
          {
            type: "tool",
            tool: "skill",
            state: { status: "completed", input: { name: "automationbench-api" } },
          },
          ...(agent === "source-investigator"
            ? [
                {
                  type: "tool",
                  tool: "bash",
                  state: {
                    status: "completed",
                    input: { command: "python3 automationbench_tool.py fetch GET https://api/read" },
                  },
                },
              ]
            : []),
        ],
      })),
      {
        info: { agent: "implementation-engineer", role: "assistant", sessionID: "ses_impl" },
        parts: [
          {
            type: "tool",
            tool: "skill",
            state: { status: "completed", input: { name: "automationbench-api" } },
          },
        ],
      },
      {
        info: { agent: "implementation-engineer", role: "assistant", sessionID: "ses_impl" },
        parts: [
          {
            type: "tool",
            tool: "bash",
            state: {
              status: "completed",
              input: {
                command: "rg automationbench_tool.py README.md",
                description: "Inspect documentation that mentions python3 automationbench_tool.py",
              },
            },
          },
          {
            type: "tool",
            tool: "bash",
            state: { status: "completed", input: { command: "python3 automationbench_tool.py search contacts" } },
          },
        ],
      },
      {
        info: { agent: "test-engineer", role: "assistant", sessionID: "ses_test" },
        parts: [
          {
            type: "tool",
            tool: "skill",
            state: { status: "completed", input: { name: "automationbench-api" } },
          },
        ],
      },
      {
        info: { agent: "test-engineer", role: "assistant", sessionID: "ses_test" },
        parts: [
          {
            type: "tool",
            tool: "bash",
            state: { status: "completed", input: { command: "python3 automationbench_tool.py fetch GET https://api" } },
          },
        ],
      },
    ]
    const projection = auditSkillProjection({ profile: "advanced", matrix })
    const coverage = await auditDispatchedSkillCoverage({ projection, transcript })
    // Exactly what the runner seals: one audited value written into both files.
    const skill = {
      name: "automationbench-api",
      ref: "default/skill/automationbench-api",
      revision: 1,
      projection,
      dispatched_coverage: coverage,
    }
    const projectionFile = { profile: "advanced", skill, matrix }

    expect(
      await auditSkillEvidenceSeal({ profile: "advanced", resultSkill: skill, projectionFile, transcript }),
    ).toMatchObject({
      passed: true,
      coverage: {
        passed: true,
        runtime_adherence_passed: true,
        dispatched_owner_sessions: [
          { agent_id: "implementation-engineer", session_id: "ses_impl" },
          { agent_id: "orchestrator", session_id: "ses_orchestrator" },
          { agent_id: "requirement-engineer", session_id: "ses_requirement-engineer" },
          { agent_id: "solution-architect", session_id: "ses_solution-architect" },
          { agent_id: "source-investigator", session_id: "ses_source-investigator" },
          { agent_id: "test-engineer", session_id: "ses_test" },
        ],
        successful_skill_loads: [
          { agent_id: "orchestrator", session_id: "ses_orchestrator" },
          { agent_id: "requirement-engineer", session_id: "ses_requirement-engineer" },
          { agent_id: "solution-architect", session_id: "ses_solution-architect" },
          { agent_id: "source-investigator", session_id: "ses_source-investigator" },
          { agent_id: "implementation-engineer", session_id: "ses_impl" },
          { agent_id: "test-engineer", session_id: "ses_test" },
        ],
        benchmark_client_attempts: [
          { agent_id: "source-investigator", session_id: "ses_source-investigator", status: "completed" },
          { agent_id: "implementation-engineer", session_id: "ses_impl", status: "completed" },
          { agent_id: "test-engineer", session_id: "ses_test", status: "completed" },
        ],
        violations: [],
        runtime_adherence_violations: [],
      },
      violations: [],
    })

    // The shipped wiring bug: the receipt file carried the coverage and `result.json` did not, so
    // every otherwise-valid run would have been rejected by the checkers instead of scored.
    const { dispatched_coverage: _omitted, ...skillWithoutCoverage } = skill
    expect(
      await auditSkillEvidenceSeal({
        profile: "advanced",
        resultSkill: skillWithoutCoverage,
        projectionFile,
        transcript,
      }),
    ).toMatchObject({ passed: false, violations: ["result_coverage_mismatch"] })

    // And the inverse: a receipt that disagrees with the sealed result is never silently accepted.
    expect(
      await auditSkillEvidenceSeal({
        profile: "advanced",
        resultSkill: skill,
        projectionFile: { ...projectionFile, skill: skillWithoutCoverage },
        transcript,
      }),
    ).toMatchObject({ passed: false, violations: ["receipt_coverage_mismatch", "result_coverage_mismatch"] })

    const legacySkill = {
      ...skill,
      dispatched_coverage: {
        passed: true,
        dispatched_agents: coverage.dispatched_agents,
        uncovered_agents: [],
      },
    }
    expect(
      await auditSkillEvidenceSeal({
        profile: "advanced",
        resultSkill: legacySkill,
        projectionFile: { ...projectionFile, skill: legacySkill },
        transcript,
      }),
    ).toMatchObject({
      passed: false,
      violations: ["receipt_coverage_mismatch"],
    })
  })

  test("rejects a run whose transcript shows an Agent the Skill projection never described", async () => {
    const projection = {
      mounted_agents: [
        "implementation-engineer",
        "orchestrator",
        "requirement-engineer",
        "solution-architect",
        "source-investigator",
        "test-engineer",
      ],
      unmountable_agents: [],
    }
    // This fixture isolates projection accounting: user Messages prove dispatch identity, while the
    // preceding sealed-receipt fixture owns assistant runtime-load and command-order evidence.
    const transcript = (agents: string[]) =>
      agents.map((agent, index) => ({ info: { agent, role: "user", sessionID: `ses_projection_${index}` } }))

    expect(
      await auditDispatchedSkillCoverage({
        projection,
        transcript: transcript(["orchestrator", "implementation-engineer", "source-investigator"]),
      }),
    ).toMatchObject({ passed: true, uncovered_agents: [] })

    // The real failure: `SkillMount.matrix()` omitted scheduler-only `universal-build`, so the
    // pre-Task projection audit passed while the worker that performed every mutation searched an
    // empty Skill surface. Two sealed Advanced runs carried that false positive.
    expect(
      await auditDispatchedSkillCoverage({
        projection,
        transcript: transcript(["orchestrator", "universal-build"]),
      }),
    ).toMatchObject({
      passed: false,
      dispatched_agents: ["orchestrator", "universal-build"],
      uncovered_agents: ["universal-build"],
    })
  })

  test("preserves official scoring while reporting explicit Skill runtime non-adherence", async () => {
    const projection = {
      skill_name: "automationbench-api",
      mounted_agents: ["base-developer", "base-tester"],
      unmountable_agents: [{ agent_id: "orchestrator" }],
    }
    const transcript = [
      {
        info: { agent: "base-developer", role: "assistant", sessionID: "ses_developer" },
        parts: [
          {
            type: "tool",
            tool: "skill",
            state: { status: "error", input: { name: "automationbench-api" } },
          },
          {
            type: "tool",
            tool: "bash",
            state: { status: "error", input: { command: "python3 automationbench_tool.py search leads" } },
          },
          {
            type: "tool",
            tool: "skill",
            state: { status: "completed", input: { name: "automationbench-api" } },
          },
        ],
      },
      {
        info: { agent: "base-tester", role: "assistant", sessionID: "ses_tester_load" },
        parts: [
          {
            type: "tool",
            tool: "skill",
            state: { status: "completed", input: { name: "automationbench-api" } },
          },
        ],
      },
      {
        info: { agent: "base-tester", role: "assistant", sessionID: "ses_tester_client" },
        parts: [
          {
            type: "tool",
            tool: "bash",
            state: { status: "completed", input: { command: "python3 automationbench_tool.py fetch GET https://api" } },
          },
        ],
      },
      {
        info: { agent: "orchestrator", role: "assistant", sessionID: "ses_orchestrator" },
        parts: [
          {
            type: "tool",
            tool: "bash",
            state: { status: "completed", input: { command: "python3 automationbench_tool.py search leads" } },
          },
        ],
      },
    ]
    const coverage = await auditDispatchedSkillCoverage({
      projection,
      transcript,
    })

    expect(coverage).toMatchObject({
      passed: true,
      runtime_adherence_passed: false,
      missing_skill_loads: [{ agent_id: "base-tester", session_id: "ses_tester_client" }],
      client_before_skill_load: [
        { agent_id: "base-developer", session_id: "ses_developer", status: "error" },
        { agent_id: "base-tester", session_id: "ses_tester_client", status: "completed" },
      ],
      unmounted_client_attempts: [{ agent_id: "orchestrator", session_id: "ses_orchestrator", status: "completed" }],
      violations: [],
      runtime_adherence_violations: [
        "missing_skill_load:base-tester:ses_tester_client",
        "client_before_skill_load:base-developer:ses_developer:0:1",
        "client_before_skill_load:base-tester:ses_tester_client:2:0",
        "client_by_unmounted_agent:orchestrator:ses_orchestrator:3:0",
      ],
    })
    const naturalOutcome = auditTaskOutcome("inactive", transcript, settledExecution)
    expect(naturalOutcome).toMatchObject({ passed: true, scored_terminal: true, outcome: "completed" })
    expect(
      automationBenchRunValidity({
        taskOutcomePassed: naturalOutcome.scored_terminal,
        profilePassed: true,
        isolationPassed: true,
        promptCompositionPassed: true,
        skillProjectionPassed: true,
        skillCoveragePassed: coverage.passed,
        skillRuntimeAdherencePassed: coverage.runtime_adherence_passed,
      }),
    ).toEqual({ valid: true, runtime_adherence_passed: false })
  })

  test("seals the last successful failed-run observation or a typed unavailable receipt", async () => {
    const transcript = [
      {
        info: { agent: "base-developer", role: "assistant", sessionID: "ses_developer" },
        parts: [
          {
            type: "tool",
            tool: "skill",
            state: { status: "completed", input: { name: "automationbench-api" } },
          },
        ],
      },
      {
        info: { agent: "base-developer", role: "assistant", sessionID: "ses_developer" },
        parts: [
          {
            type: "tool",
            tool: "bash",
            state: { status: "completed", input: { command: "python3 automationbench_tool.py search leads" } },
          },
        ],
      },
    ]
    expect(
      await failureObservationReceipt({
        runID: "run_captured",
        runKey: "key_captured",
        taskID: "task_captured",
        capturedAt: 123,
        projection: {
          skill_name: "automationbench-api",
          mounted_agents: ["base-developer"],
          unmountable_agents: [{ agent_id: "orchestrator" }],
        },
        observation: {
          transcript,
          trace: [{ kind: "llm" }],
          interactions: [],
          benchmarkEvents: [{ sequence: 1, kind: "tool" }],
        },
      }),
    ).toMatchObject({
      status: "captured",
      reason: "last_successful_public_observation",
      captured_at: 123,
      message_count: 2,
      trace_event_count: 1,
      benchmark_event_count: 1,
      skill_runtime_coverage: {
        passed: true,
        runtime_adherence_passed: true,
        successful_skill_loads: [{ agent_id: "base-developer", session_id: "ses_developer" }],
        benchmark_client_attempts: [{ agent_id: "base-developer", session_id: "ses_developer" }],
      },
    })
    expect(
      await failureObservationReceipt({
        runID: "run_unavailable",
        runKey: "key_unavailable",
        capturedAt: 456,
      }),
    ).toEqual({
      schema_version: 1,
      run_id: "run_unavailable",
      run_key: "key_unavailable",
      task_id: null,
      mission_id: null,
      mission_session_id: null,
      task_ids: [],
      status: "unavailable",
      reason: "mission_not_created",
      captured_at: null,
      message_count: 0,
      mission_message_count: 0,
      task_message_count: 0,
      trace_event_count: 0,
      interaction_count: 0,
      benchmark_event_count: 0,
      skill_runtime_coverage: null,
    })
    expect(
      await failureObservationReceipt({
        runID: "run_unobserved",
        runKey: "key_unobserved",
        taskID: "task_unobserved",
        capturedAt: 789,
      }),
    ).toMatchObject({
      task_id: "task_unobserved",
      status: "unavailable",
      reason: "no_successful_observation",
      captured_at: null,
      skill_runtime_coverage: null,
    })
  })

  test("scores settled Task activity and reports exact infrastructure failures", () => {
    const transcript = [{ parts: [{ type: "text", text: "The task produced its final result." }] }]
    expect(auditTaskOutcome("inactive", transcript, settledExecution)).toMatchObject({
      passed: true,
      scored_terminal: true,
      outcome: "completed",
    })

    const infrastructure = auditTaskOutcome("inactive", [
      {
        parts: [
          {
            type: "tool",
            tool: "dispatch_agent",
            state: {
              status: "error",
              output: JSON.stringify({
                kind: "infrastructure_failure",
                operation: "build_adapter",
                message: "MCP failed",
              }),
            },
          },
        ],
      },
    ])
    expect(infrastructure).toMatchObject({
      passed: false,
      scored_terminal: false,
      outcome: "invalid_terminal",
      infrastructure_failures: [{ operation: "build_adapter", message: "MCP failed" }],
    })
    expect(auditTaskOutcome("running", transcript)).toMatchObject({
      lifecycle_status: "running",
      outcome: "invalid_terminal",
    })
  })

  test("accepts terminal evidence only after every execution occurrence settles", () => {
    const terminal = (type: string) => ({
      sessionID: "worker",
      inputMessageID: "worker-input",
      events: [{ status: { type } }],
    })
    expect(
      auditTerminalQuiescence({
        task: { id: "task", status: "inactive" },
        executionProjection: {
          taskID: "task",
          stopBoundaries: [],
          occurrences: [
            terminal("terminal"),
            {
              agent: "orchestrator",
              sessionID: "root",
              inputMessageID: "root-input",
              events: [{ status: { type: "idle" } }],
            },
          ],
        },
      }),
    ).toMatchObject({ passed: true, occurrence_count: 2, unsettled_occurrences: [] })
    expect(
      auditTerminalQuiescence({
        task: { id: "task", status: "inactive" },
        executionProjection: {
          taskID: "task",
          stopBoundaries: [],
          occurrences: [
            terminal("terminal"),
            {
              agent: "base-developer",
              sessionID: "session-late",
              inputMessageID: "late-input",
              events: [{ status: { type: "streaming" } }],
            },
          ],
        },
      }),
    ).toMatchObject({
      passed: false,
      unsettled_occurrences: [{ agent: "base-developer", session_id: "session-late", last_status: "streaming" }],
    })
  })

  test("builds five rolling crossover case chains", () => {
    const wave1 = [1, 2, 3, 4, 5].map((case_index) => ({
      case_index,
      profile: case_index % 2 ? ("base" as const) : ("advanced" as const),
    }))
    const wave2 = wave1.map((item) => ({
      case_index: item.case_index,
      profile: item.profile === "base" ? ("advanced" as const) : ("base" as const),
    }))
    expect(rollingBatchChains([wave1, wave2])).toEqual(wave1.map((item, index) => [item, wave2[index]]))
    expect(rollingBatchChains([wave1.map((item) => ({ ...item, profile: "base" as const }))])).toEqual(
      wave1.map((item) => [{ ...item, profile: "base" }]),
    )
  })

  test("maps one or two missing manifest batches onto one coordinator invocation", () => {
    expect(automationBenchCoordinatorBatchIndexes("14")).toEqual([14])
    expect(automationBenchCoordinatorBatchIndexes("14,15")).toEqual([14, 15])
    expect(automationBenchCoordinatorBatchIndexes("14,16")).toEqual([14, 16])
    expect(() => automationBenchCoordinatorBatchIndexes("15,14")).toThrow(
      "Batch coordinator requires one to 120 ascending distinct positive batches",
    )
    expect(() => automationBenchCoordinatorBatchIndexes("14,14")).toThrow(
      "Batch coordinator requires one to 120 ascending distinct positive batches",
    )
  })

  test("keeps both plans anchored on the dashboard", () => {
    expect(
      activeAutomationBenchBatchRunIDs(
        [{ batch_run_id: "batch-14" }],
        [{ batch_run_id: "batch-14" }, { batch_run_id: "batch-15" }],
      ),
    ).toEqual(new Set(["batch-14", "batch-15"]))
  })

  test("admits two independent five-case batches up to ten shared trial leases", () => {
    const candidate = (caseIndex: number, batchIndex: number) => ({
      run_id: `run-${caseIndex}`,
      pid: caseIndex,
      case_id: `domain:task-${caseIndex}`,
      profile: "base" as const,
      started_at: caseIndex,
      batch_run_id: `batch-${batchIndex}`,
      batch_index: batchIndex,
      batch_plan_sha256: String(batchIndex).repeat(64),
    })
    let active: AutomationBenchTrialLease[] = []
    for (const caseIndex of [56, 57, 58, 59, 60, 61, 62, 63, 64, 65]) {
      const batchIndex = caseIndex <= 60 ? 12 : 13
      const result = acquireAutomationBenchTrialLease({
        active,
        candidate: candidate(caseIndex, batchIndex),
        maxConcurrent: 10,
        maxPerBatch: 5,
      })
      expect(result.acquired).toBe(true)
      active = result.active
    }
    expect({
      total: active.length,
      batch12: active.filter((item) => item.batch_index === 12).length,
      batch13: active.filter((item) => item.batch_index === 13).length,
      cases: active.map((item) => item.case_id),
      eleventh: acquireAutomationBenchTrialLease({
        active,
        candidate: candidate(66, 14),
        maxConcurrent: 10,
        maxPerBatch: 5,
      }),
    }).toEqual({
      total: 10,
      batch12: 5,
      batch13: 5,
      cases: Array.from({ length: 10 }, (_, offset) => `domain:task-${offset + 56}`),
      eleventh: { acquired: false, reason: "global_concurrency_exhausted", active },
    })
  })

  test("keeps five rolling case slots busy and continues each case after a settled invalid attempt", async () => {
    const wave1 = [1, 2, 3, 4, 5].map((case_index) => ({
      case_index,
      profile: case_index % 2 ? ("base" as const) : ("advanced" as const),
    }))
    const wave2 = wave1.map((item) => ({
      case_index: item.case_index,
      profile: item.profile === "base" ? ("advanced" as const) : ("base" as const),
    }))
    let active = 0
    let peak = 0
    const outcomes = await executeRollingBatchChains({
      chains: rollingBatchChains([wave1, wave2]),
      shouldRun: () => true,
      run: async (slot, waveIndex) => {
        active += 1
        peak = Math.max(peak, active)
        await Bun.sleep(slot.case_index)
        active -= 1
        return {
          ...slot,
          wave_index: waveIndex,
          status: slot.case_index === 1 && waveIndex === 1 ? "invalid" : "scored",
        }
      },
    })
    expect({ peak, active, outcomes }).toEqual({
      peak: 5,
      active: 0,
      outcomes: wave1.map((first, index) => [
        { ...first, wave_index: 1, status: index === 0 ? "invalid" : "scored" },
        { ...wave2[index]!, wave_index: 2, status: "scored" },
      ]),
    })
  })

  test("preserves and excludes the exact five-run wrong-repetition incident", () => {
    const cases = [1, 2, 3, 4, 5].map((case_index) => ({ case_index }))
    const wave = cases.map((item) => ({ ...item, profile: "base" as const }))
    const launched = wave.map((item) => ({
      ...item,
      run_status: "failed",
      exit_code: 1,
      run_id: `wrong-repetition-${item.case_index}`,
    }))
    const plan = {
      schema_version: 2,
      batch_run_id: "wrong-repetition-batch",
      batch_index: 1,
      repetition: 2,
      model: "openai/gpt-5.6-luna",
      launch_mode: "mission",
      profiles: ["base" as const],
      trial_concurrency: 5,
      schedule_mode: "rolling_case_slots_v1",
      cases,
      waves: [wave],
    }
    const attempts = launched.map((item) => ({
      run_id: item.run_id,
      benchmark: {
        batch_run_id: plan.batch_run_id,
        batch_plan_sha256: "wrong-repetition-plan-sha",
        batch_index: 1,
        wave_index: 1,
        case_index: item.case_index,
        repetition: 2,
      },
      opencorvus: { profile: "base" as const, model: plan.model, launch_mode: "mission" },
    }))
    const dispositions = Object.fromEntries(
      launched.map((item) => [item.run_id, { status: "invalid_bug", reason: "wrong_test_set_repetition" }]),
    )
    expect(
      auditExcludedWrongExperimentBatch({
        plan,
        receipt: {
          schema_version: 1,
          batch_run_id: plan.batch_run_id,
          batch_index: 1,
          repetition: 2,
          status: "failed",
          wave_1: { launched, eligible: [] },
        },
        attempts,
        dispositions,
        model: plan.model,
        planSHA256: "wrong-repetition-plan-sha",
      }),
    ).toEqual({
      passed: true,
      run_ids: launched.map((item) => item.run_id).sort(),
      violations: [],
    })
  })

  test("projects active and terminal attempts ahead of an unstarted planned slot", () => {
    const invalidation = { status: "invalid_bug", reason: "host_decision_ambiguous" }
    expect([
      plannedAutomationBenchSlotState({ active: true, invalidation }),
      plannedAutomationBenchSlotState({ active: false, invalidation }),
      plannedAutomationBenchSlotState({ active: false }),
    ]).toEqual([{ kind: "running" }, { kind: "invalidated", ...invalidation }, { kind: "queued" }])
  })

  test("reduces 120 paired receipts including the three-digit boundary", () => {
    const batchIndexes = Array.from({ length: 120 }, (_, i) => i + 1)
    const profiles = ["base", "advanced"]
    const id = crypto.randomUUID()
    const batches = batchIndexes.flatMap((index) =>
      profiles.map((profile) => {
        const name = batchArtifactName(index, id, "receipt", 600)
        const decoded = decodeBatchArtifact(name, 600)!
        expect(decoded).toEqual({ index, runID: id, kind: "receipt" })
        return {
          profiles: [profile],
          receipt: { batch_index: decoded.index },
          audit: { passed: true, status: "completed" },
        }
      }),
    )
    expect(batchArtifactName(100, id, "receipt", 600)).toBe("batch-100-" + id + "-receipt.json")
    expect(missingCompletedBatchProfileReceipts({ batches: batches.slice(0, -1), batchIndexes, profiles })).toEqual([
      { batch_index: 120, profile: "advanced" },
    ])
  })

  test("projects and matches the complete Luna Mission Advanced batch-plan identity", () => {
    const plan = {
      schema_version: 2,
      batch_index: 4,
      model: "openai/gpt-5.6-luna",
      launch_mode: "mission",
      repetition: 1,
      trial_concurrency: 5,
      schedule_mode: "rolling_case_slots_v1",
      profiles: ["advanced"],
      cases: Array.from({ length: 5 }, (_, offset) => ({ case_index: 16 + offset })),
    }
    const expected = {
      schema_version: 2,
      batch_index: 4,
      model: "openai/gpt-5.6-luna",
      launch_mode: "mission",
      repetition: 1,
      trial_concurrency: 5,
      schedule_mode: "rolling_case_slots_v1",
      profiles: ["advanced"],
      case_count: 5,
    }
    expect(automationBenchBatchPlanIdentity(plan)).toEqual(expected)
    expect(automationBenchBatchPlanMatches(plan, expected)).toBe(true)
  })

  test("maps legacy, current, and unsupported batch-plan schemas to the explicit audit contract", () => {
    expect([
      auditAutomationBenchBatchPlanSchema({ schema_version: 1 }),
      auditAutomationBenchBatchPlanSchema({ schema_version: 2, repetition: 1 }),
      auditAutomationBenchBatchPlanSchema({ schema_version: 2 }),
      auditAutomationBenchBatchPlanSchema({ schema_version: 3, repetition: 1 }),
      auditAutomationBenchBatchPlanSchema({ schema_version: "1" }),
      auditAutomationBenchBatchPlanSchema({ schema_version: "2", repetition: "1" }),
    ]).toEqual([
      { passed: true, schema_version: 1, repetition: null, legacy: true, reason: null },
      { passed: true, schema_version: 2, repetition: 1, legacy: false, reason: null },
      { passed: false, schema_version: 2, repetition: null, legacy: false, reason: "batch_plan_schema" },
      { passed: false, schema_version: 3, repetition: 1, legacy: false, reason: "batch_plan_schema" },
      { passed: false, schema_version: null, repetition: null, legacy: false, reason: "batch_plan_schema" },
      { passed: false, schema_version: null, repetition: null, legacy: false, reason: "batch_plan_schema" },
    ])
  })

  test("keeps the plan-selected sealed run when an accidental current duplicate exists", () => {
    const selected = { run_id: "sealed-61", benchmark: { case_index: 61 } }
    const duplicate = { run_id: "duplicate-61", benchmark: { case_index: 61 } }
    expect(
      reconcileAutomationBenchBatchCandidates({
        profile: "base",
        preexisting: [selected],
        current: [duplicate],
      }),
    ).toEqual(new Map([[61, selected]]))
    expect(() =>
      reconcileAutomationBenchBatchCandidates({
        profile: "base",
        preexisting: [],
        current: [selected, duplicate],
      }),
    ).toThrow("Multiple eligible candidates exist for base case 61")
  })

  test("normalizes trace, Skill, and benchmark calls onto aligned lanes", () => {
    const events = normalizeTrajectory({
      transcript,
      trace: [
        { ts: 100, kind: "llm_request", agentName: "base-developer" },
        { ts: 160, kind: "agent_turn", agentName: "base-developer" },
      ],
      benchmarkEvents: [{ sequence: 1, ts: 135, end: 145, kind: "tool", tool: "api_fetch" }],
    })
    expect(events.map((event) => [event.lane, event.kind, event.label])).toEqual([
      ["base-developer", "turn", "agent_turn"],
      ["base-developer", "skill", "skill"],
      ["automationbench", "benchmark", "api_fetch"],
    ])
    expect(
      renderTrajectorySVG({ title: "Base trial", events, tokens: summarizeTranscriptUsage(transcript) }),
    ).toContain("Aligned OpenCorvus agent and AutomationBench tool trajectory.")
  })
})

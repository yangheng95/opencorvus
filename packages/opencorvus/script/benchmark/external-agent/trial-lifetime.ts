import { BridgeTask, BridgeScore } from "./bridge-contract"
import { within } from "./operation"
import z from "zod"
import { RealProviderAudit } from "../../real-provider-audit"
import { currentLeaseOwner } from "./lease-owner"
import fs from "node:fs/promises"
import path from "node:path"
import crypto from "node:crypto"
import {
  applyIsolatedTestUserEnvironment,
  bootstrapIsolatedTestRuntime,
  removeIsolatedTestRuntime,
} from "@opencorvus-ai/util/test-runtime-environment"
import { prepareTestProcessSupervisor } from "../../prepare-test-process-supervisor"
import {
  EXTERNAL_BENCHMARK_SCHEMA_VERSION,
  acquireAutomationBenchTrialLease,
  automationBenchHarnessRequest,
  automationBenchRunValidity,
  auditBenchmarkIsolation,
  auditTaskBoundPromptCompositionCoverage,
  auditDispatchedSkillCoverage,
  auditMissionOutcome,
  missionWorkflowEvidence,
  auditMissionRunBinding,
  completeTaskTraceReceipt,
  normalizeTrajectory,
  renderTrajectorySVG,
  summarizeBenchmarkToolEvents,
  analyzePromptComposition,
  summarizeTranscriptUsage,
  summarizeProviderUsageRows,
  summarizeProviderUsageByAgent,
  automationBenchRestrictedShellSourceFile,
} from "./contract"
import { readCompleteTaskTraceEvents } from "./trace-evidence"
import { readBenchmarkSourceEvidence } from "./source-evidence"
import { databaseSnapshot } from "./runtime-evidence"
import {
  trial,
  outputDirectory,
  runID,
  runKey,
  startedAt,
  arguments_,
  caseID,
  throwIfTerminationRequested,
  toolSocketDirectory,
  bridgeEventsPath,
  initialWorldPath,
  finalWorldPath,
  toolSocketPath,
  terminationAbort,
  skillProjectionPath,
  scheduledWakeEvidence,
  removeTerminationHandlers,
} from "./trial-context"
import { redactor, verifySourceProjection, ledgerRows } from "./trial-provider"
import {
  AUTOMATIONBENCH_VERSION,
  loadFrozenCase,
  loadBatchAuthority,
  SCRIPT_DIRECTORY,
  AUTOMATIONBENCH_SOURCE_REVISION,
  CLEANUP_TIMEOUT_MS,
} from "./trial-input"
import { updateActiveLeases } from "./trial-lease"
import { startAutomationBenchBridge, readJSONLines, replayAutomationBenchScore } from "./bridge-client"
import { seedProject, projectBenchmarkSkill } from "./trial-skills"
import { chownAgentTree, verifyAgentShellIsolation } from "./trial-isolation"
import { requestJSON } from "./trial-transport"
import { waitForTerminal, waitForTerminalQuiescence } from "./trial-settlement"
import { captureFailureObservationEvidence, writeEvidenceManifest } from "./trial-evidence"

export async function runTrial() {
  let primaryFailure: unknown
  try {
    trial.stage = "run_start"
    await fs.writeFile(
      path.join(outputDirectory, "run-start.json"),
      redactor.serialize(
        {
          schema_version: EXTERNAL_BENCHMARK_SCHEMA_VERSION,
          run: { id: runID, key: runKey, started_at: startedAt, status: "started" },
          benchmark: {
            name: "automationbench",
            version: AUTOMATIONBENCH_VERSION,
            domain: arguments_.domain,
            task: arguments_.task,
            case_id: caseID,
            repetition: arguments_.repetition,
            batch_run_id: arguments_.batchRunID,
            batch_index: arguments_.batchIndex,
            wave_index: arguments_.waveIndex,
          },
          opencorvus: { profile: arguments_.profile, model: arguments_.model, launch_mode: "mission" },
          process: { pid: process.pid },
        },
        2,
      ) + "\n",
      { encoding: "utf8", flag: "wx" },
    )
    if (process.platform !== "linux" || process.getuid?.() !== 0) {
      throw new Error("Formal AutomationBench runs require the WSL2 Linux root-owned Host boundary")
    }
    trial.stage = "protected_root_isolation"
    const protectedRoots = [arguments_.output, path.dirname(arguments_.batchAuthorization)]
    const protectedRootFacts = await Promise.all(
      protectedRoots.map(async (target) => {
        const [lstat, realpath, stat] = await Promise.all([fs.lstat(target), fs.realpath(target), fs.stat(target)])
        return {
          path: target,
          realpath,
          uid: stat.uid,
          mode: (stat.mode & 0o777).toString(8).padStart(3, "0"),
          passed: lstat.isDirectory() && realpath === target && stat.uid === 0 && (stat.mode & 0o777) === 0o700,
        }
      }),
    )
    if (protectedRootFacts.some((item) => !item.passed)) {
      throw new Error(`Benchmark protected root audit failed: ${JSON.stringify(protectedRootFacts)}`)
    }
    const protectedRootAudit = {
      schema_version: 1,
      passed: true,
      evidence: protectedRootFacts[0],
      control: protectedRootFacts[1],
    }
    throwIfTerminationRequested()
    trial.stage = "case_set_preflight"
    trial.frozenCaseInfo = await loadFrozenCase(arguments_)
    trial.stage = "batch_authority_preflight"
    trial.batchAuthority = await loadBatchAuthority(arguments_, trial.frozenCaseInfo.case)
    trial.stage = "trial_lease"
    const lease = await updateActiveLeases(arguments_.output, (active) =>
      acquireAutomationBenchTrialLease({
        active,
        candidate: {
          run_id: runID,
          ...currentLeaseOwner(),
          case_id: caseID,
          profile: arguments_.profile,
          started_at: startedAt,
          batch_run_id: arguments_.batchRunID,
          batch_index: arguments_.batchIndex,
          batch_plan_sha256: trial.batchAuthority!.sha256,
        },
        maxConcurrent: 10,
        maxPerBatch: 5,
      }),
    )
    if (!lease.acquired) {
      throw new Error(`AutomationBench trial lease rejected: ${lease.reason}`)
    }
    trial.leaseAcquired = true
    throwIfTerminationRequested()
    trial.agentUID = 60_000 + trial.frozenCaseInfo.case.case_index
    await fs.mkdir("/run/opencorvus-automationbench", { recursive: true, mode: 0o711 })
    await fs.chmod("/run/opencorvus-automationbench", 0o711)
    await fs.mkdir(toolSocketDirectory, { mode: 0o700 })
    await fs.chown(toolSocketDirectory, trial.agentUID, trial.agentUID)
    trial.stage = "source_preflight"
    trial.runSource = await readBenchmarkSourceEvidence()
    if (
      !trial.runSource.worktree_clean ||
      trial.batchAuthority.executionIdentity?.commit !== trial.runSource.commit ||
      trial.batchAuthority.executionIdentity?.benchmark_bundle_sha256 !== trial.runSource.benchmark_bundle_sha256 ||
      trial.batchAuthority.executionIdentity?.case_set_manifest_sha256 !== trial.frozenCaseInfo.manifest_sha256
    ) {
      throw new Error("Trial runtime, harness and case manifest must match the committed batch execution identity")
    }
    trial.source = await verifySourceProjection(arguments_)
    trial.stage = "bridge_start"
    trial.bridge = await startAutomationBenchBridge(
      arguments_,
      trial.frozenCaseInfo.case,
      bridgeEventsPath,
      initialWorldPath,
      finalWorldPath,
      toolSocketPath,
      trial.agentUID,
      terminationAbort.signal,
    )
    trial.stage = "runtime_bootstrap"
    trial.isolatedRuntime = await bootstrapIsolatedTestRuntime("runner")
    applyIsolatedTestUserEnvironment(trial.isolatedRuntime)
    const testProcessSupervisor = prepareTestProcessSupervisor()
    if (testProcessSupervisor) process.env.OPENCORVUS_PROCESS_SUPERVISOR = testProcessSupervisor
    const isolatedHome = path.join(trial.isolatedRuntime.processRoot, "opencorvus-home")
    process.env.OPENCORVUS_HOME = isolatedHome
    trial.isolatedData = path.join(isolatedHome, "data")
    await fs.mkdir(trial.isolatedData, { recursive: true })
    await Promise.all([
      fs.copyFile(trial.source.authPath, path.join(trial.isolatedData, "auth.json")),
      fs.copyFile(trial.source.modelsPath, path.join(trial.isolatedData, "models.json")),
    ])
    await Promise.all([
      fs.chmod(trial.isolatedData, 0o700),
      fs.chmod(path.join(trial.isolatedData, "auth.json"), 0o600),
      fs.chmod(path.join(trial.isolatedData, "models.json"), 0o600),
    ])
    trial.projectDirectory = path.join(trial.isolatedRuntime.processRoot, "project")
    await fs.mkdir(trial.projectDirectory, { recursive: true })
    const seededSkill = await seedProject({
      projectDirectory: trial.projectDirectory,
      socketPath: trial.bridge.toolSocketPath,
    })
    const agentHome = `/tmp/opencorvus-benchmark-agent-${runID}`
    await fs.mkdir(agentHome, { mode: 0o700 })
    await Promise.all([
      fs.chmod(trial.isolatedRuntime.ownerRoot, 0o711),
      fs.chmod(trial.isolatedRuntime.processRoot, 0o711),
    ])
    await chownAgentTree(trial.projectDirectory, trial.agentUID)
    process.env.GIT_CONFIG_COUNT = "1"
    process.env.GIT_CONFIG_KEY_0 = "safe.directory"
    process.env.GIT_CONFIG_VALUE_0 = trial.projectDirectory
    process.env.OPENCORVUS_BENCH_AGENT_UID = String(trial.agentUID)
    process.env.OPENCORVUS_BENCH_AGENT_HOME = agentHome
    process.env.SHELL = arguments_.restrictedShell
    trial.stage = "agent_shell_isolation"
    const sandboxAudit = await verifyAgentShellIsolation({
      projectDirectory: trial.projectDirectory,
      agentUID: trial.agentUID,
      agentHome,
      toolSocketPath,
      sourceData: arguments_.sourceData,
      evaluatorRoot: path.dirname(path.dirname(arguments_.python)),
      isolatedData: trial.isolatedData,
      bridgePID: trial.bridge.process.pid,
      restrictedShell: arguments_.restrictedShell,
      expectedRestrictedShell: path.join(
        SCRIPT_DIRECTORY,
        automationBenchRestrictedShellSourceFile({
          caseIndex: trial.frozenCaseInfo.case.case_index,
          baseCount: 50,
          extendedCount: trial.frozenCaseInfo.case_count,
        }) ?? "invalid-restricted-shell-authority",
      ),
      caseIndex: trial.frozenCaseInfo.case.case_index,
      baseCaseCount: 50,
      extendedCaseCount: trial.frozenCaseInfo.case_count,
      evidenceRoot: arguments_.output,
      controlRoot: path.dirname(arguments_.batchAuthorization),
    })
    trial.stage = "runtime_imports"
    const { Database } = await import("@/storage/db")
    trial.closeDatabase = () => Database.close()
    const ingress = await import("@/engine/task-root-ingress-delivery")
    trial.waitForIngressDeliveryHooks = ingress.waitForIngressDeliveryHooksForTest
    const protocolBridge = await import("@/orchestrator/protocol/message-bridge")
    trial.waitForProtocolDeliveryIdle = protocolBridge.awaitTaskMessageProtocolBridgeIdle
    const schedulerMessages = await import("@/protocol/scheduler-message")
    trial.drainMissionSchedulerMessages = schedulerMessages.SchedulerMessageDeliveryService.runDueNow
    const schedulerDelivery = await import("@/protocol/delivery")
    trial.missionSchedulerSettlement = () => {
      if (!trial.missionSessionID) throw new Error("Mission Session identity is unavailable for scheduler settlement")
      return schedulerDelivery.auditSchedulerSessionDeliverySettlement(trial.missionSessionID)
    }
    const automationService = await import("@/scheduler/automation-service")
    trial.pendingDelayedWakeSchedule = automationService.AutomationService.pendingDelayedWakeSchedule
    const { SessionStatus } = await import("@/session/status")
    trial.readSessionActivity = SessionStatus.getActivity
    const providerActivity = await import("@/session/session.sql")
    trial.runtimeActivityDiagnostics = () => ({
      captured_at: Date.now(),
      sessions: Object.fromEntries(
        Object.keys(SessionStatus.list()).map((sessionID) => [sessionID, SessionStatus.getActivity(sessionID)]),
      ),
      provider_activity: Database.use((db) => ({
        requests: db.select().from(providerActivity.ProviderActivityRequestTable).all(),
        outcomes: db.select().from(providerActivity.ProviderActivityOutcomeTable).all(),
      })),
    })
    const { Session } = await import("@/session")
    const engineStore = await import("@/engine/store")
    const conversationView = await import("@/conversation/view")
    trial.captureIndependentTranscriptSurface = async () => {
      if (!trial.missionID || !trial.missionSessionID) return undefined
      const missionMessages = (await Session.messages({ sessionID: trial.missionSessionID })).filter(
        conversationView.conversationMessageHasDisplay,
      )
      const taskRows = await Promise.all(
        trial.taskIDs.map(async (currentTaskID) => {
          const sessionIDs = engineStore.sessionIDsForTask(currentTaskID)
          const messages = (await Promise.all(sessionIDs.map((sessionID) => Session.messages({ sessionID }))))
            .flat()
            .filter(conversationView.conversationMessageHasDisplay)
          return messages.map((message) => ({
            surface: "task" as const,
            owner_id: currentTaskID,
            message_id: message.info.id,
            session_id: message.info.sessionID,
          }))
        }),
      )
      return [
        ...missionMessages.map((message) => ({
          surface: "mission" as const,
          owner_id: trial.missionID!,
          message_id: message.info.id,
          session_id: message.info.sessionID,
        })),
        ...taskRows.flat(),
      ]
    }
    const { Log } = await import("@/util/log")
    const { Global } = await import("@/global")
    const { Server } = await import("@/server/server")
    const { declareNativeTaskProcessDeployment } = await import("@/runtime/task-process-deployment")
    await Log.init({ print: false })
    trial.runtimeLogPath = Log.file()
    trial.flushRuntimeLog = Log.flush
    const engineGitHome = path.join(Global.Path.cache, "engine-git-runtime", "home")
    await fs.mkdir(engineGitHome, { recursive: true, mode: 0o700 })
    await fs.writeFile(path.join(engineGitHome, ".gitconfig"), `[safe]\n\tdirectory = ${trial.projectDirectory}\n`, {
      encoding: "utf8",
      mode: 0o600,
      flag: "wx",
    })
    declareNativeTaskProcessDeployment()
    trial.stage = "runtime_start"
    trial.backend = Server.listen({ hostname: "127.0.0.1", port: 0, randomPort: true })
    trial.stage = "provider_preflight"
    const providerAudit = new RealProviderAudit(
      trial.source.modelID,
      null,
      undefined,
      trial.source.copiedOAuthExpiresAt ? { copiedOAuthExpiresAt: trial.source.copiedOAuthExpiresAt } : undefined,
    )
    trial.disposeAudit = () => providerAudit[Symbol.dispose]()
    providerAudit.localOrigins.add(trial.backend.url.origin)
    providerAudit.localOrigins.add(trial.bridge.adminBaseURL)
    const { Provider } = await import("@/provider/provider")
    const { Instance } = await import("@/project/instance")
    const selected = trial.source
    const projected = await Instance.provide({
      directory: trial.projectDirectory,
      fn: () => Provider.getModel(selected.providerID, selected.modelID),
    })
    if (projected.id !== trial.source.modelID || projected.api.id !== trial.source.modelID)
      throw new Error("Isolated catalog did not resolve the selected physical model")
    const preflight = await providerAudit.preflight({
      serverURL: trial.backend.url,
      model: arguments_.model,
      inactivityMs: arguments_.inactivityMs,
      activity: SessionStatus.getActivity,
    })
    trial.preflight = preflight
    trial.stage = "project_git_init"
    trial.projectInitReceipt = await requestJSON(z.looseObject({ created: z.boolean() }), "/project/current/init-git", {
      method: "POST",
    })
    trial.stage = "skill_projection"
    // Fail-closed before Task creation. The sealed receipt is written after the terminal transcript,
    // because half of it — which Agents actually ran under this projection — does not exist yet.
    // Preserve the pre-Task matrix immediately as failure evidence, then replace this unsealed file
    // with the terminal coverage receipt before the exact-file-set manifest is written.
    const skillProjection = await projectBenchmarkSkill({ profile: arguments_.profile, skill: seededSkill })
    trial.projection = skillProjection.summary.projection
    await fs.writeFile(
      skillProjectionPath,
      redactor.serialize(
        {
          schema_version: EXTERNAL_BENCHMARK_SCHEMA_VERSION,
          profile: arguments_.profile,
          skill: skillProjection.summary,
          matrix: skillProjection.matrix,
        },
        2,
      ) + "\n",
      "utf8",
    )
    trial.stage = "benchmark_task_load"
    const benchmarkTask = await trial.bridge.request(BridgeTask, "/admin/task", trial.bridge.adminToken)
    if (
      benchmarkTask.distribution_version !== trial.bridge.identity.distributionVersion ||
      benchmarkTask.package_tree_sha256 !== trial.bridge.identity.packageTreeSHA256 ||
      benchmarkTask.task_contract_sha256 !== trial.bridge.identity.taskContractSHA256 ||
      benchmarkTask.initial_world_sha256 !== trial.bridge.identity.initialWorldSHA256 ||
      benchmarkTask.example_id !== trial.frozenCaseInfo.case.example_id
    ) {
      throw new Error("AutomationBench admin task identity did not match the ready identity")
    }
    trial.stage = "mission_create"
    const harnessRequest = automationBenchHarnessRequest(benchmarkTask.prompt)
    const missionWakeInput = {
      text: harnessRequest,
      model: arguments_.model,
      productPillar: "work",
      expertSquadIDs: [arguments_.profile],
    }
    const missionWake = await requestJSON(
      z.looseObject({ missionID: z.string(), sessionID: z.string(), created: z.boolean(), productPillar: z.string() }),
      "/mission/wake",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(missionWakeInput),
      },
    )
    trial.missionID = missionWake.missionID
    trial.missionSessionID = missionWake.sessionID
    if (!missionWake.created || missionWake.productPillar !== "work") {
      throw new Error("AutomationBench Mission wake did not create the expected fresh work Mission")
    }
    trial.missionSessionReceipt = await requestJSON(
      z.looseObject({
        id: z.string(),
        kind: z.string(),
        projectID: z.string(),
        metadata: z.looseObject({
          mission: z.looseObject({
            id: z.string(),
            productPillar: z.string(),
            visibleExpertSquadIDs: z.array(z.string()),
          }),
        }),
      }),
      `/session/${trial.missionSessionID}`,
    )
    if (!trial.missionSessionReceipt.projectID)
      throw new Error("AutomationBench Mission Session omitted its project identity")
    trial.stage = "mission_execution"
    const observedTerminal = await waitForTerminal()
    const quiescence = await waitForTerminalQuiescence(observedTerminal)
    const terminal = quiescence.terminal
    const taskTranscripts = terminal.tasks.flatMap((task) => {
      const owned = new Set(engineStore.sessionIDsForTask(task.task_id))
      if (
        !task.board.task.sessionID ||
        !owned.has(task.board.task.sessionID) ||
        task.transcript.some((message) => !owned.has(message.info.sessionID))
      )
        throw new Error("Foreign Task transcript")
      return task.transcript
    })
    const attributedRequests = [...terminal.missionTranscript, ...taskTranscripts].flatMap(({ info }) => {
      if (
        info?.role !== "assistant" ||
        !info.id ||
        !info.parentID ||
        !info.sessionID ||
        !info.time?.completed ||
        info.error
      )
        return []
      if (!info.providerID) return []
      return [
        {
          requestID: providerAudit.requireReply(arguments_.model, info.sessionID, info.parentID, info),
          assistantMessageID: info.id,
          sessionID: info.sessionID,
        },
      ]
    })
    if (!attributedRequests.some((row) => row.sessionID === trial.missionSessionID))
      throw new Error("Missing streamed requests attributed to this Mission")
    const completeTaskTrace = (
      await Promise.all(
        terminal.tasks.map(async (task) => ({
          task_id: task.task_id,
          events: await readCompleteTaskTraceEvents({ traceDir: task.trace_dir, taskID: task.task_id }),
        })),
      )
    )
      .flatMap((task) => task.events)
      .sort((left, right) => Number(left.ts ?? 0) - Number(right.ts ?? 0))
    const completeTraceReceipt = completeTaskTraceReceipt(trial.taskIDs, completeTaskTrace)
    if (!completeTraceReceipt.passed) {
      throw new Error(`Complete Task trace evidence failed: ${completeTraceReceipt.violations.join(", ")}`)
    }
    trial.independentTranscriptSurface = await trial.captureIndependentTranscriptSurface?.()
    if (!trial.independentTranscriptSurface) {
      throw new Error("AutomationBench Mission transcript surface could not be rebuilt from durable Session rows")
    }
    trial.stage = "benchmark_scoring"
    const score = await trial.bridge.request(BridgeScore, "/admin/score", trial.bridge.adminToken, {})
    trial.stage = "benchmark_evidence_reconciliation"
    const benchmarkEvents = await readJSONLines(bridgeEventsPath)
    const benchmarkToolAudit = summarizeBenchmarkToolEvents(benchmarkEvents)
    if (
      !benchmarkToolAudit.sequenceValid ||
      benchmarkToolAudit.scoreEvents !== 1 ||
      benchmarkToolAudit.attempts !== score.tool_attempts ||
      benchmarkToolAudit.succeeded !== score.tool_succeeded ||
      benchmarkToolAudit.failed !== score.tool_failed ||
      score.tool_calls !== score.tool_attempts
    ) {
      throw new Error("AutomationBench scorer counters did not reconcile with the raw event ledger")
    }
    trial.stage = "benchmark_scorer_replay"
    const scorerReplayAudit = await replayAutomationBenchScore({
      arguments: arguments_,
      eventsPath: bridgeEventsPath,
      initialWorldPath,
      finalWorldPath,
      expected: { ...score, initial_world_sha256: trial.bridge.identity.initialWorldSHA256 },
    })
    const transcriptTokens = summarizeTranscriptUsage(terminal.allTranscript)
    const providerUsageLedger = ledgerRows(path.join(trial.isolatedData, "opencorvus.db"), preflight.sessionID)
    const tokens = summarizeProviderUsageRows(providerUsageLedger)
    const tracedSessionIDs = new Set(
      completeTaskTrace.map((event) => event.sessionID).filter((value): value is string => typeof value === "string"),
    )
    const promptCompositionAudit = auditTaskBoundPromptCompositionCoverage({
      traceEvents: completeTaskTrace,
      providerRows: providerUsageLedger,
      missionSessionID: trial.missionSessionID!,
    })
    const promptComposition = analyzePromptComposition(completeTaskTrace)
    const trajectory = normalizeTrajectory({
      transcript: terminal.allTranscript,
      trace: completeTaskTrace,
      benchmarkEvents,
    })
    const finishedAt = Date.now()
    const lifecycleStatus = terminal.missionStatus.status
    const missionSession = trial.missionSessionReceipt
    const taskBoards = terminal.tasks.map((task) => ({ task_id: task.task_id, board: task.board }))
    const profileAudit = auditMissionRunBinding({
      resultProfile: arguments_.profile,
      resultModel: arguments_.model,
      resultMissionID: trial.missionID,
      resultMissionSessionID: trial.missionSessionID,
      resultTaskIDs: trial.taskIDs,
      wakeRequest: missionWakeInput,
      wakeResponse: missionWake,
      missionSession,
      missionRecord: terminal.missionRecord,
      missionStatus: terminal.missionStatus,
      projectGitInit: trial.projectInitReceipt,
      taskBoards,
    })
    const { workflowBindings, selectedWorkflowIDs } = missionWorkflowEvidence(taskBoards)
    const isolationAudit = auditBenchmarkIsolation(terminal.allTranscript, {
      protectedPaths: [
        path.dirname(path.dirname(arguments_.python)),
        path.join(SCRIPT_DIRECTORY, "automationbench_bridge.py"),
        arguments_.sourceData,
        trial.source.authPath,
        trial.source.modelsPath,
        trial.isolatedData,
        path.join(trial.isolatedData, "auth.json"),
        path.join(trial.isolatedData, "models.json"),
      ],
      forbiddenMarkers: [
        "/admin/task",
        "/admin/score",
        "task_contract_sha256",
        "automationbench.rubric",
        "task_completed_correctly",
        "assertion_results",
      ],
      protectedSecrets: trial.source.protectedSecrets,
    })
    const missionOutcomeAudit = auditMissionOutcome({
      missionRecord: terminal.missionRecord,
      missionStatus: terminal.missionStatus,
      missionTranscript: terminal.missionTranscript,
      taskTranscripts: terminal.tasks.map((task) => ({
        task_id: task.task_id,
        observation: task.board.observation,
        lifecycle_status: task.board.task?.status,
        transcript: task.transcript,
      })),
    })
    const skillCoverageAudit = await auditDispatchedSkillCoverage({
      projection: skillProjection.summary.projection,
      transcript: terminal.transcript,
    })
    const skillEvidence = { ...skillProjection.summary, dispatched_coverage: skillCoverageAudit }
    const validity = automationBenchRunValidity({
      taskOutcomePassed: missionOutcomeAudit.scored_terminal,
      profilePassed: profileAudit.passed,
      isolationPassed: isolationAudit.passed,
      promptCompositionPassed: promptCompositionAudit.passed,
      skillProjectionPassed: skillProjection.summary.projection.passed,
      skillCoveragePassed: skillCoverageAudit.passed,
      skillRuntimeAdherencePassed: skillCoverageAudit.runtime_adherence_passed,
    })
    const valid = validity.valid
    const invalidReason = !missionOutcomeAudit.scored_terminal
      ? "OpenCorvus Mission or one of its child Tasks did not reach a natural scorable terminal"
      : !skillProjection.summary.projection.passed
        ? "The experimental Skill was not projected onto the Expert Squad's agents"
        : !skillCoverageAudit.passed
          ? `Experimental Skill runtime evidence failed (${skillCoverageAudit.violations.join(", ")})`
          : !profileAudit.passed
            ? "OpenCorvus Mission or child Task bound a different Expert Squad profile"
            : !promptCompositionAudit.passed
              ? `Prompt composition evidence did not cover the Provider ledger (${promptCompositionAudit.violations.join(", ")})`
              : !isolationAudit.passed
                ? "OpenCorvus transcript touched protected benchmark evaluator state"
                : null
    const result = {
      schema_version: EXTERNAL_BENCHMARK_SCHEMA_VERSION,
      run: {
        id: runID,
        key: runKey,
        started_at: startedAt,
        finished_at: finishedAt,
        duration_ms: finishedAt - startedAt,
        status: valid ? "scored" : "invalid",
      },
      benchmark: {
        name: "automationbench",
        version: AUTOMATIONBENCH_VERSION,
        source_revision: AUTOMATIONBENCH_SOURCE_REVISION,
        distribution_version: trial.bridge.identity.distributionVersion,
        package_tree_sha256: trial.bridge.identity.packageTreeSHA256,
        task_contract_schema: trial.bridge.identity.taskContractSchema,
        task_contract_sha256: trial.bridge.identity.taskContractSHA256,
        harness_request_sha256: crypto.createHash("sha256").update(harnessRequest).digest("hex"),
        prompt_mapping: "remove_stock_single_model_turn_budget_and_use_mission_intake_v3",
        split: "public",
        domain: arguments_.domain,
        task: arguments_.task,
        example_id: benchmarkTask.example_id,
        case_index: trial.frozenCaseInfo.case.case_index,
        batch_index: trial.frozenCaseInfo.case.batch_index,
        batch_run_id: arguments_.batchRunID,
        batch_plan_sha256: trial.batchAuthority.sha256,
        wave_index: arguments_.waveIndex,
        repetition: arguments_.repetition,
        case_set_manifest_sha256: trial.frozenCaseInfo.manifest_sha256,
        case_set_canonical_sha256: trial.frozenCaseInfo.manifest_canonical_sha256,
        dataset_index_sha256: trial.frozenCaseInfo.dataset_index_sha256,
        toolset: "api",
        repetitions: 1,
        metrics: valid
          ? {
              partial_credit: score.partial_credit,
              task_completed_correctly: score.task_completed_correctly,
            }
          : null,
        diagnostic_metrics: {
          partial_credit: score.partial_credit,
          task_completed_correctly: score.task_completed_correctly,
        },
        assertion_results: score.assertion_results,
        scorer_state_schema: score.scorer_state_schema,
        transient_assertion_state: score.transient_assertion_state,
        end_state_sha256: score.end_state_sha256,
        initial_world_sha256: trial.bridge.identity.initialWorldSHA256,
        final_world_sha256: score.final_world_sha256,
        tool_calls: score.tool_calls,
        tool_attempts: score.tool_attempts,
        tool_succeeded: score.tool_succeeded,
        tool_failed: score.tool_failed,
        max_in_flight_stateless: score.max_in_flight_stateless,
        tool_event_audit: benchmarkToolAudit,
        scorer_replay_audit: { passed: true, file: "scorer-replay-audit.json" },
      },
      opencorvus: {
        commit: trial.runSource.commit,
        source: trial.runSource,
        launch_mode: "mission",
        mission_id: trial.missionID,
        mission_session_id: trial.missionSessionID,
        task_id: trial.taskIDs.length === 1 ? trial.taskID : null,
        task_ids: trial.taskIDs,
        lifecycle_status: lifecycleStatus,
        mission_outcome_audit: missionOutcomeAudit,
        terminal_quiescence_audit: quiescence.audit,
        profile: arguments_.profile,
        model: arguments_.model,
        skill: skillEvidence,
        selected_workflow_ids: selectedWorkflowIDs,
        workflow_bindings: workflowBindings,
        profile_audit: profileAudit,
        isolation_audit: isolationAudit,
        sandbox_isolation_audit: sandboxAudit,
        protected_root_isolation_audit: protectedRootAudit,
        agent_isolation_uid: trial.agentUID,
        provider_preflight: {
          ...preflight,
          credential_kind: trial.source.credentialKind,
          catalog_model: trial.source.modelID,
          request_ids: attributedRequests,
          provider_id: trial.source.providerID,
          model_id: trial.source.modelID,
        },
        tokens,
        prompt_composition_audit: promptCompositionAudit,
        prompt_composition: promptComposition,
        tokens_by_agent: summarizeProviderUsageByAgent(providerUsageLedger),
        transcript_token_reconciliation: transcriptTokens,
        sessions: new Set(terminal.allTranscript.map((message) => message.info?.sessionID).filter(Boolean)).size,
        agents: [...new Set(terminal.allTranscript.map((message) => message.info?.agent).filter(Boolean))],
        trace_events: completeTaskTrace.length,
        trace_scope: {
          kind: "task_bound_agent_trace",
          mission_session_traced: false,
          mission_usage_preserved_in_provider_ledger: true,
          traced_session_ids: [...tracedSessionIDs].sort(),
          complete_task_trace: completeTraceReceipt,
        },
        interactions: terminal.interactions,
      },
      comparison: {
        leaderboard_eligible: false,
        reason: valid
          ? "One frozen public case under the 50-case OpenCorvus Mission Base matrix; official AutomationBench uses a held-out private set."
          : `${invalidReason}; rubric values are diagnostic only.`,
      },
    }
    const resultPath = path.join(outputDirectory, "result.json")
    const tracePath = path.join(outputDirectory, "opencorvus-trace.json")
    const transcriptPath = path.join(outputDirectory, "opencorvus-transcript.json")
    const boardPath = path.join(outputDirectory, "terminal-board.json")
    const missionReceiptPath = path.join(outputDirectory, "mission-receipt.json")
    const missionTranscriptPath = path.join(outputDirectory, "mission-transcript.json")
    const taskTranscriptsPath = path.join(outputDirectory, "task-transcripts.json")
    const interactionsPath = path.join(outputDirectory, "opencorvus-interactions.json")
    const taskInteractionsPath = path.join(outputDirectory, "task-interactions.json")
    const providerLedgerPath = path.join(outputDirectory, "provider-usage-ledger.json")
    const scorerReplayPath = path.join(outputDirectory, "scorer-replay-audit.json")
    const sandboxAuditPath = path.join(outputDirectory, "sandbox-isolation-audit.json")
    const protectedRootAuditPath = path.join(outputDirectory, "protected-root-isolation-audit.json")
    const trajectoryPath = path.join(outputDirectory, "trajectory.json")
    const svgPath = path.join(outputDirectory, "trajectory.svg")
    await Promise.all([
      fs.writeFile(
        skillProjectionPath,
        redactor.serialize(
          {
            schema_version: EXTERNAL_BENCHMARK_SCHEMA_VERSION,
            profile: arguments_.profile,
            skill: skillEvidence,
            matrix: skillProjection.matrix,
          },
          2,
        ) + "\n",
        "utf8",
      ),
      fs.writeFile(resultPath, redactor.serialize(result, 2) + "\n", "utf8"),
      fs.writeFile(tracePath, redactor.serialize(completeTaskTrace, 2) + "\n", "utf8"),
      fs.writeFile(transcriptPath, redactor.serialize(terminal.transcript, 2) + "\n", "utf8"),
      fs.writeFile(missionTranscriptPath, redactor.serialize(terminal.missionTranscript, 2) + "\n", "utf8"),
      fs.writeFile(interactionsPath, redactor.serialize(terminal.interactions, 2) + "\n", "utf8"),
      fs.writeFile(
        taskInteractionsPath,
        redactor.serialize(
          terminal.tasks.map((task) => ({ task_id: task.task_id, interactions: task.interactions })),
          2,
        ) + "\n",
        "utf8",
      ),
      fs.writeFile(
        taskTranscriptsPath,
        redactor.serialize(
          terminal.tasks.map((task) => ({ task_id: task.task_id, transcript: task.transcript })),
          2,
        ) + "\n",
        "utf8",
      ),
      fs.writeFile(boardPath, redactor.serialize(terminal.board, 2) + "\n", "utf8"),
      fs.writeFile(
        missionReceiptPath,
        redactor.serialize(
          {
            schema_version: EXTERNAL_BENCHMARK_SCHEMA_VERSION,
            launch_mode: "mission",
            request: missionWakeInput,
            response: missionWake,
            project_git_init: trial.projectInitReceipt,
            mission_session: missionSession,
            bound_profile: profileAudit,
            workflow_bindings: workflowBindings,
          },
          2,
        ) + "\n",
        "utf8",
      ),
      fs.writeFile(providerLedgerPath, redactor.serialize(providerUsageLedger, 2) + "\n", "utf8"),
      fs.writeFile(scorerReplayPath, redactor.serialize(scorerReplayAudit, 2) + "\n", "utf8"),
      fs.writeFile(sandboxAuditPath, redactor.serialize(sandboxAudit, 2) + "\n", "utf8"),
      fs.writeFile(protectedRootAuditPath, redactor.serialize(protectedRootAudit, 2) + "\n", "utf8"),
      fs.writeFile(trajectoryPath, redactor.serialize(trajectory, 2) + "\n", "utf8"),
      fs.writeFile(
        svgPath,
        redactor.redact(
          renderTrajectorySVG({
            title: `AutomationBench ${arguments_.task} · ${arguments_.profile}`,
            events: trajectory,
            tokens,
            runDurationMs: finishedAt - startedAt,
            modelCalls: tokens.modelCalls,
            toolCalls: score.tool_calls,
          }),
        ),
        "utf8",
      ),
    ])
    trial.stage = "complete"
    process.stdout.write(redactor.serialize({ event: "result", resultPath, svgPath, result }) + "\n")
    if (!valid) process.exitCode = 2
  } catch (error) {
    primaryFailure = error
    try {
      await captureFailureObservationEvidence()
    } catch (captureError) {
      await fs
        .writeFile(
          path.join(outputDirectory, "failure-observation-receipt.json"),
          redactor.serialize(
            {
              schema_version: EXTERNAL_BENCHMARK_SCHEMA_VERSION,
              run_id: runID,
              run_key: runKey,
              task_id: trial.taskID ?? null,
              task_ids: trial.taskIDs,
              mission_id: trial.missionID ?? null,
              mission_session_id: trial.missionSessionID ?? null,
              status: "capture_failed",
              reason: captureError instanceof Error ? captureError.name : "UnknownError",
            },
            2,
          ) + "\n",
          { encoding: "utf8", flag: "wx" },
        )
        .catch(() => undefined)
    }
    if (trial.runtimeLogPath && trial.source) {
      await trial.flushRuntimeLog?.().catch(() => undefined)
      const rawRuntimeLog = await fs.readFile(trial.runtimeLogPath, "utf8").catch(() => "")
      const redactedRuntimeLog = redactor.diagnostic(rawRuntimeLog)
      await fs
        .writeFile(path.join(outputDirectory, "opencorvus-runtime.log"), redactedRuntimeLog, {
          encoding: "utf8",
          flag: "wx",
        })
        .catch(() => undefined)
    }
    const failure = {
      schema_version: EXTERNAL_BENCHMARK_SCHEMA_VERSION,
      run: {
        id: runID,
        key: runKey,
        started_at: startedAt,
        failed_at: Date.now(),
        status: trial.stage === "provider_preflight" ? "blocked_preflight" : "failed",
        stage: trial.stage,
      },
      benchmark: {
        name: "automationbench",
        version: AUTOMATIONBENCH_VERSION,
        source_revision: AUTOMATIONBENCH_SOURCE_REVISION,
        distribution_version: trial.bridge?.identity.distributionVersion ?? null,
        package_tree_sha256: trial.bridge?.identity.packageTreeSHA256 ?? null,
        task_contract_schema: trial.bridge?.identity.taskContractSchema ?? null,
        task_contract_sha256: trial.bridge?.identity.taskContractSHA256 ?? null,
        split: "public",
        domain: arguments_.domain,
        task: arguments_.task,
        case_index: trial.frozenCaseInfo?.case.case_index ?? null,
        batch_index: trial.frozenCaseInfo?.case.batch_index ?? null,
        batch_run_id: arguments_.batchRunID,
        batch_plan_sha256: trial.batchAuthority?.sha256 ?? null,
        wave_index: arguments_.waveIndex,
        repetition: arguments_.repetition,
        case_set_manifest_sha256: trial.frozenCaseInfo?.manifest_sha256 ?? null,
        case_set_canonical_sha256: trial.frozenCaseInfo?.manifest_canonical_sha256 ?? null,
        dataset_index_sha256: trial.frozenCaseInfo?.dataset_index_sha256 ?? null,
      },
      opencorvus: {
        profile: arguments_.profile,
        model: arguments_.model,
        launch_mode: "mission",
        mission_id: trial.missionID ?? null,
        mission_session_id: trial.missionSessionID ?? null,
        task_id: trial.taskIDs.length === 1 ? (trial.taskID ?? null) : null,
        task_ids: trial.taskIDs,
        source: trial.runSource ?? null,
      },
      error:
        error instanceof Error
          ? { name: error.name, message: redactor.diagnostic(error.message) }
          : { name: "UnknownError", message: redactor.diagnostic(String(error)) },
    }
    await fs.writeFile(path.join(outputDirectory, "failure.json"), redactor.diagnosticJSON(failure, 2) + "\n", "utf8")
    process.stdout.write(redactor.diagnosticJSON({ event: "failure", failure }) + "\n")
    throw error
  } finally {
    const failures: unknown[] = []
    if (trial.waitForIngressDeliveryHooks) {
      try {
        await within(trial.waitForIngressDeliveryHooks(), CLEANUP_TIMEOUT_MS, "Ingress cleanup")
      } catch (error) {
        failures.push(error)
      }
    }
    if (trial.drainMissionSchedulerMessages) {
      try {
        await within(
          trial.activeMissionSchedulerDrain ?? trial.drainMissionSchedulerMessages(),
          CLEANUP_TIMEOUT_MS,
          "Mission scheduler cleanup",
        )
      } catch (error) {
        failures.push(error)
      }
    }
    if (trial.waitForProtocolDeliveryIdle) {
      try {
        await within(trial.waitForProtocolDeliveryIdle(), CLEANUP_TIMEOUT_MS, "Mission protocol cleanup")
      } catch (error) {
        failures.push(error)
      }
    }
    if (trial.backend) {
      try {
        await trial.backend.stop(true)
      } catch (error) {
        failures.push(error)
      }
    }
    if (trial.closeDatabase) {
      try {
        trial.closeDatabase()
      } catch (error) {
        failures.push(error)
      }
    }
    if (trial.bridge) {
      try {
        trial.bridge.process.kill()
        try {
          await within(trial.bridge.process.exited, CLEANUP_TIMEOUT_MS, "Bridge cleanup")
        } catch {
          trial.bridge.process.kill("SIGKILL")
          await within(trial.bridge.process.exited, CLEANUP_TIMEOUT_MS, "Bridge forced cleanup")
        }
        await fs.rm(trial.bridge.toolSocketPath, { force: true })
      } catch (error) {
        failures.push(error)
      }
    }
    if (process.platform === "linux") {
      try {
        await fs.rm(toolSocketPath, { force: true })
        await fs.rmdir(toolSocketDirectory)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") failures.push(error)
      }
    }
    try {
      await fs.writeFile(
        path.join(outputDirectory, "scheduled-wake-observations.json"),
        redactor.serialize(
          {
            schema_version: EXTERNAL_BENCHMARK_SCHEMA_VERSION,
            run_id: runID,
            run_key: runKey,
            events: scheduledWakeEvidence,
          },
          2,
        ) + "\n",
        { encoding: "utf8", flag: "wx" },
      )
    } catch (error) {
      failures.push(error)
    }
    // A run that failed before the runtime opened its database has nothing to snapshot. Treating that
    // as a cleanup failure would permanently invalidate an attempt whose real stage is `blocked_preflight`.
    const isolatedDatabasePath = trial.isolatedData ? path.join(trial.isolatedData, "opencorvus.db") : ""
    let databasePresent = false
    if (isolatedDatabasePath) {
      try {
        await fs.stat(isolatedDatabasePath)
        databasePresent = true
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") failures.push(error)
      }
    }
    if (databasePresent) {
      try {
        const snapshot = databaseSnapshot(isolatedDatabasePath, trial.independentTranscriptSurface)
        await fs.writeFile(
          path.join(outputDirectory, "runtime-database-snapshot.json"),
          redactor.serialize(
            {
              schema_version: EXTERNAL_BENCHMARK_SCHEMA_VERSION,
              run_id: runID,
              run_key: runKey,
              launch_mode: "mission",
              mission_id: trial.missionID ?? null,
              mission_session_id: trial.missionSessionID ?? null,
              task_id: trial.taskIDs.length === 1 ? (trial.taskID ?? null) : null,
              task_ids: trial.taskIDs,
              tables: snapshot.requested,
              missing_tables: snapshot.missing,
              provider_preflight: trial.preflight,
              rows: snapshot.tables,
            },
            2,
          ) + "\n",
          { encoding: "utf8", flag: "wx" },
        )
      } catch (error) {
        failures.push(error)
      }
    }
    if (trial.isolatedRuntime) {
      try {
        await removeIsolatedTestRuntime(trial.isolatedRuntime)
      } catch (error) {
        failures.push(error)
      }
    }
    if (process.platform === "linux") {
      const agentHome = `/tmp/opencorvus-benchmark-agent-${runID}`
      try {
        await fs.rmdir(agentHome)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") failures.push(error)
      }
    }
    delete process.env.OPENCORVUS_BENCH_AGENT_UID
    delete process.env.OPENCORVUS_BENCH_AGENT_HOME
    if (trial.leaseAcquired) {
      try {
        await updateActiveLeases(arguments_.output, (active) => ({
          active: active.filter(
            (lease) => lease.run_id !== runID || lease.occurrenceID !== currentLeaseOwner().occurrenceID,
          ),
        }))
      } catch (error) {
        failures.push(error)
      }
    }
    try {
      if (failures.length > 0) {
        await fs.writeFile(
          path.join(outputDirectory, "cleanup-failure.json"),
          redactor.serialize(
            {
              schema_version: EXTERNAL_BENCHMARK_SCHEMA_VERSION,
              run_id: runID,
              run_key: runKey,
              failures: failures.map((error) =>
                error instanceof Error
                  ? { name: error.name, message: redactor.diagnostic(error.message) }
                  : { name: "UnknownError", message: redactor.diagnostic(String(error)) },
              ),
            },
            2,
          ) + "\n",
          "utf8",
        )
      }
    } catch (error) {
      failures.push(error)
    }
    try {
      await writeEvidenceManifest()
    } catch (error) {
      failures.push(error)
      try {
        await fs.writeFile(
          path.join(outputDirectory, "evidence-seal-failure.json"),
          redactor.serialize(
            {
              schema_version: EXTERNAL_BENCHMARK_SCHEMA_VERSION,
              run_id: runID,
              run_key: runKey,
              error:
                error instanceof Error
                  ? { name: error.name, message: redactor.diagnostic(error.message) }
                  : { name: "UnknownError", message: redactor.diagnostic(String(error)) },
            },
            2,
          ) + "\n",
          "utf8",
        )
      } catch (reportError) {
        failures.push(reportError)
      }
    }
    try {
      trial.disposeAudit?.()
    } catch (error) {
      failures.push(error)
    }
    try {
      removeTerminationHandlers()
    } catch (error) {
      failures.push(error)
    }
    if (failures.length && primaryFailure !== undefined) failures.unshift(primaryFailure)
    if (failures.length === 1) throw failures[0]
    if (failures.length > 1) throw new AggregateError(failures, "AutomationBench pilot cleanup failed")
  }
}

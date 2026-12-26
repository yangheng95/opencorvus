import { parseProviderFile } from "../../real-provider-audit"
import { decodeBatchArtifact, readBatchReceipt } from "./batch-artifact"
import type { Board, TranscriptMessage, BenchmarkIdentity, Terminal, Attempt, Batch } from "./evidence-model"
import { decodeBenchmarkEvents } from "./event-record"
import crypto from "node:crypto"
import fs from "node:fs/promises"
import path from "node:path"
import { NodeProcess } from "@opencorvus-ai/util/process-node"
import { readSealedSandboxAudit, type SealedFile, verifyAutomationBenchRestrictedShells } from "./restricted-shell-evidence"
import { inspectAutomationBenchTerminalCostEvidence } from "./terminal-cost-evidence"
import {
  AUTOMATIONBENCH_SETTLED_BATCH_STATUSES,
  auditAutomationBenchTerminalCohortIdentity,
  auditInstalledRestrictedShell,
  auditBenchmarkIsolation,
  auditAutomationBenchBatchPlanSchema,
  auditBatchEvidence,
  auditExcludedWrongExperimentBatch,
  auditSkillEvidenceSeal,
  auditTaskInfrastructureIncidents,
  auditMissionOutcome,
  missionWorkflowEvidence,
  auditMissionEvidenceLineage,
  auditMissionEvidenceCollections,
  auditTaskBoundPromptCompositionCoverage,
  auditTaskTraceScopeSeal,
  auditLegacyTraceEnvironmentAttestation,
  auditBatchReceiptRedaction,
  auditMissionQuiescence,
  auditMissionRunBinding,
  evidenceFileSetMatches,
  missingCompletedBatchProfileReceipts,
  reusableBatchCandidateRunIDs,
  sourceAuthSecretLeaves,
  summarizeBenchmarkToolEvents,
  auditScorerReplayEvidence,
  summarizeProviderUsageRows,
  providerUsageMatchesModel,
  type ProviderUsageRow,
} from "./contract"

function digest(bytes: Uint8Array | string) {
  return crypto.createHash("sha256").update(bytes).digest("hex")
}

export class EvidenceBoundaryError extends Error {
  override readonly name = "EvidenceBoundaryError"
}
export class EvidenceContentTypeError extends Error {
  override readonly name = "EvidenceContentTypeError"
}

export async function evidenceInventory(directory: string) {
  const root = path.resolve(directory)
  const realRoot = await fs.realpath(root)
  const files: string[] = []
  const images = new Set<string>()
  const byDirectory = new Map<string, string[]>()
  const byName = new Set<string>()
  function canonical(name: string) {
    if (
      typeof name !== "string" ||
      !name ||
      path.isAbsolute(name) ||
      name.includes("\\") ||
      name.includes(":") ||
      name.includes("\0") ||
      name.split("/").some((segment) => segment === "" || segment === "." || segment === "..")
    )
      throw new EvidenceBoundaryError("Noncanonical evidence path: " + name)
    return name
  }
  async function visit(file: string) {
    const stat = await fs.lstat(file)
    if (stat.isSymbolicLink() || (!stat.isFile() && !stat.isDirectory()))
      throw new EvidenceBoundaryError("Expected regular evidence file or directory: " + file)
    const real = await fs.realpath(file)
    const relative = path.relative(root, file)
    if (path.relative(realRoot, real) !== relative)
      throw new EvidenceBoundaryError("Resolved evidence path escapes its identity: " + file)
    if (file !== root) canonical(relative.split(path.sep).join("/"))
    if (stat.isDirectory()) {
      byDirectory.set(file, [])
      for (const name of (await fs.readdir(file)).sort()) await visit(path.join(file, canonical(name)))
      return
    }
    if (file === root) throw new EvidenceBoundaryError("Evidence root must be a directory")
    const extension = path.extname(file).toLowerCase()
    if ([".png", ".jpg", ".jpeg", ".gif"].includes(extension)) {
      const handle = await fs.open(file, "r")
      try {
        const opened = await handle.stat()
        if (!opened.isFile() || opened.dev !== stat.dev || opened.ino !== stat.ino)
          throw new EvidenceBoundaryError("Evidence identity changed: " + file)
        const head = Buffer.alloc(12),
          tail = Buffer.alloc(12)
        await handle.read(head, 0, 12, 0)
        await handle.read(tail, 0, 12, Math.max(0, stat.size - 12))
        const valid =
          extension === ".png"
            ? head.subarray(0, 8).toString("hex") === "89504e470d0a1a0a" &&
              tail.toString("hex") === "0000000049454e44ae426082"
            : extension === ".gif"
              ? ["GIF87a", "GIF89a"].includes(head.toString("ascii", 0, 6)) && tail[11] === 0x3b
              : head.subarray(0, 3).toString("hex") === "ffd8ff" && tail.readUInt16BE(10) === 0xffd9
        if (!valid) throw new EvidenceContentTypeError("Evidence image content-type mismatch: " + relative)
        images.add(file)
      } finally {
        await handle.close()
      }
    }
    files.push(file)
    byName.add(file)
    byDirectory.get(path.dirname(file))!.push(path.basename(file))
  }
  await visit(root)
  return {
    files,
    images,
    names: (directory: string) => byDirectory.get(directory) ?? [],
    requireFile(name: string, parent = root) {
      const file = path.join(parent, canonical(name))
      if (!byName.has(file)) throw new EvidenceBoundaryError("Undeclared evidence file: " + name)
      return file
    },
  }
}

async function runPython(python: string, args: string[], input?: string) {
  const result = await NodeProcess.run({
    command: { executable: python, args },
    cwd: import.meta.dir,
    input,
    deadlineAt: Date.now() + 120_000,
    maxOutputBytes: 16 * 1024 * 1024,
    nothrow: true,
  })
  const decoder = new TextDecoder()
  return {
    exitCode: result.receipt.exitCode,
    stdout: decoder.decode(result.stdout),
    stderr: decoder.decode(result.stderr),
  }
}

export async function verifySelectedCaseSet(input: { python: string; manifest: string; sha256: string }) {
  const { exitCode, stdout, stderr } = await runPython(input.python, [
    path.join(import.meta.dir, "freeze_automationbench_case_set.py"),
    "--verify-manifest",
    input.manifest,
  ])
  const report = stdout.trim() ? JSON.parse(stdout) : undefined
  if (exitCode !== 0 || report?.passed !== true || report.manifest_sha256 !== input.sha256)
    throw new Error(
      "Selected manifest does not match the official dataset: " +
        JSON.stringify(report?.violations ?? stderr.trim().slice(0, 2000)),
    )
}

export async function replayScore(directory: string, payload: Terminal, python: string) {
  if (!payload.benchmark.domain) throw new Error("Missing benchmark domain")
  const expected = {
    partial_credit: payload.benchmark.diagnostic_metrics?.partial_credit ?? payload.benchmark.metrics?.partial_credit,
    task_completed_correctly:
      payload.benchmark.diagnostic_metrics?.task_completed_correctly ??
      payload.benchmark.metrics?.task_completed_correctly,
    assertion_results: payload.benchmark.assertion_results,
    scorer_state_schema: payload.benchmark.scorer_state_schema,
    transient_assertion_state: payload.benchmark.transient_assertion_state,
    end_state_sha256: payload.benchmark.end_state_sha256,
    tool_attempts: payload.benchmark.tool_attempts,
    tool_succeeded: payload.benchmark.tool_succeeded,
    tool_failed: payload.benchmark.tool_failed,
    initial_world_sha256: payload.benchmark.initial_world_sha256,
    final_world_sha256: payload.benchmark.final_world_sha256,
  }
  const { exitCode, stdout, stderr } = await runPython(
    python,
    [
      path.join(import.meta.dir, "verify_automationbench_replay.py"),
      "--domain",
      payload.benchmark.domain,
      "--task",
      payload.benchmark.task,
      "--events",
      path.join(directory, "automationbench-events.jsonl"),
      "--initial-world",
      path.join(directory, "automationbench-initial-world.json"),
      "--final-world",
      path.join(directory, "automationbench-final-world.json"),
    ],
    JSON.stringify(expected),
  )
  if (exitCode !== 0) throw new Error(`Independent scorer replay failed: ${stderr.trim() || `exit ${exitCode}`}`)
  return JSON.parse(stdout)
}

if (import.meta.main) {
  const values = new Map<string, string>()
  for (let index = 2; index < process.argv.length; index += 2) {
    const key = process.argv[index]
    const value = process.argv[index + 1]
    if (!key?.startsWith("--") || value === undefined)
      throw new Error("Expected --root, --source-data, and --python values")
    values.set(key.slice(2), value)
  }
  const rootValue = values.get("root")
  const sourceDataValue = values.get("source-data")
  const pythonValue = values.get("python")
  const baseRestrictedShellValue = values.get("base-restricted-shell")
  const extendedRestrictedShellValue = values.get("extended-restricted-shell")
  const model = values.get("model")
  const caseSetValue = values.get("case-set")
  if (
    !rootValue ||
    !sourceDataValue ||
    !pythonValue ||
    !baseRestrictedShellValue ||
    !extendedRestrictedShellValue ||
    !model ||
    !caseSetValue
  ) {
    throw new Error(
      "--root, --source-data, --python, --base-restricted-shell, --extended-restricted-shell, --model, and --case-set are required",
    )
  }
  const root = path.resolve(rootValue)
  const sourceData = path.resolve(sourceDataValue)
  const python = path.resolve(pythonValue)
  const baseRestrictedShell = path.resolve(baseRestrictedShellValue)
  const extendedRestrictedShell = path.resolve(extendedRestrictedShellValue)
  const finalMode = values.get("mode") === "final"
  const finalProfiles = (values.get("profiles") ?? "base,advanced").split(",").map((item) => item.trim())
  if (
    finalProfiles.length < 1 ||
    finalProfiles.length > 2 ||
    new Set(finalProfiles).size !== finalProfiles.length ||
    finalProfiles.some((profile) => profile !== "base" && profile !== "advanced")
  ) {
    throw new Error("--profiles must be base, advanced, or base,advanced")
  }
  const caseSetPath = path.resolve(caseSetValue)
  const restrictedShells = await verifyAutomationBenchRestrictedShells({
    base: baseRestrictedShell,
    extended: extendedRestrictedShell,
  })

  const inventory = await evidenceInventory(root)
  const files = inventory.files
  const batchArtifactFiles = files.filter((file) => file.startsWith(path.join(root, "batch-plans") + path.sep))

  async function verifyManifest(directory: string, runID: unknown, runKey: unknown) {
    const manifest = JSON.parse(await fs.readFile(path.join(directory, "evidence-manifest.json"), "utf8")) as {
      run_id?: string
      run_key?: string
      files: SealedFile[]
    }
    if (
      (runID !== undefined && manifest.run_id !== runID) ||
      (runKey !== undefined && manifest.run_key !== runKey) ||
      ((runID !== undefined || runKey !== undefined) &&
        (manifest.run_id === undefined || manifest.run_key === undefined))
    ) {
      throw new Error(`Run manifest identity mismatch: ${directory}`)
    }
    const actual = inventory.names(directory).filter((name) => name !== "evidence-manifest.json")
    if (
      !evidenceFileSetMatches(
        actual,
        manifest.files.map((entry) => entry.path),
      )
    ) {
      throw new Error(`Run manifest file-set mismatch: ${directory}`)
    }
    for (const expected of manifest.files) {
      const bytes = await fs.readFile(inventory.requireFile(expected.path, directory))
      if (bytes.byteLength !== expected.bytes || digest(bytes) !== expected.sha256) {
        throw new Error(`Run manifest content mismatch: ${path.join(directory, expected.path)}`)
      }
    }
    return manifest as typeof manifest & { redacted_from_manifest_sha256?: string }
  }

  function collectStrings(value: unknown, result: string[]) {
    if (typeof value === "string") {
      result.push(value)
    } else if (Array.isArray(value)) {
      for (const item of value) collectStrings(item, result)
    } else if (value && typeof value === "object") {
      for (const item of Object.values(value)) collectStrings(item, result)
    }
  }

  const paperManifest = JSON.parse(await fs.readFile(path.join(root, "paper-artifact-manifest.json"), "utf8")) as {
    files: SealedFile[]
  }
  if (new Set(paperManifest.files.map((item) => item.path)).size !== paperManifest.files.length) {
    throw new Error("Paper artifact manifest contains duplicate paths")
  }
  for (const expected of paperManifest.files) {
    const bytes = await fs.readFile(inventory.requireFile(expected.path))
    if (bytes.byteLength !== expected.bytes || digest(bytes) !== expected.sha256) {
      throw new Error(`Paper artifact mismatch: ${expected.path}`)
    }
  }

  const protectedSecrets = sourceAuthSecretLeaves(
    parseProviderFile(await fs.readFile(path.join(sourceData, "auth.json"), "utf8"), "auth.json"),
  )
  if (protectedSecrets.length === 0) throw new Error("Source auth did not contain recognized credential leaves")
  const caseSetBytes = await fs.readFile(caseSetPath)
  const caseSetSHA256 = digest(caseSetBytes)
  const caseSet = JSON.parse(caseSetBytes.toString("utf8")) as {
    package_tree_sha256: string
    selection: { count: number; dataset_index_sha256: string }
    cases: BenchmarkIdentity[]
  }
  const caseSetCanonicalSHA256 = digest(JSON.stringify(caseSet))
  if (
    !Number.isInteger(caseSet.selection?.count) ||
    caseSet.selection.count < 5 ||
    caseSet.selection.count % 5 !== 0 ||
    caseSet.cases?.length !== caseSet.selection.count ||
    caseSet.cases.some((item, index) => item.case_index !== index + 1 || item.batch_index !== Math.floor(index / 5) + 1)
  ) {
    throw new Error("Verifier requires an ordered AutomationBench manifest with five-case batches")
  }
  const caseSetArtifactNames = [`automationbench-case-set-${caseSet.selection.count}.json`]
  if (digest(await fs.readFile(path.join(root, caseSetArtifactNames[0]!))) !== caseSetSHA256) {
    throw new Error("Paper case-set copy does not match the selected manifest")
  }
  await verifySelectedCaseSet({ python, manifest: caseSetPath, sha256: caseSetSHA256 })
  const secretFindings: string[] = []
  for (const file of files) {
    const text = await fs.readFile(file, "utf8")
    // Image metadata and appended text can contain a token even on a file
    // with a valid signature. Scan raw content for every class.
    const strings = [text]
    if (path.extname(file).toLowerCase() === ".json") {
      try {
        collectStrings(JSON.parse(text), strings)
      } catch {}
    } else if (path.extname(file).toLowerCase() === ".jsonl") {
      for (const line of text.split(/\r?\n/).filter(Boolean)) {
        try {
          collectStrings(JSON.parse(line), strings)
        } catch {
          secretFindings.push(path.relative(root, file).replaceAll("\\", "/"))
        }
      }
    }
    const ephemeral = /tool_token.{0,120}?[0-9a-f]{48}\b/is.test(text) || /Bearer\s+[0-9a-f]{48}\b/i.test(text)
    const sourceSecret = protectedSecrets.some((secret) => strings.some((value) => value.includes(secret.value)))
    if (ephemeral || sourceSecret) secretFindings.push(path.relative(root, file).replaceAll("\\", "/"))
  }
  if (secretFindings.length > 0) {
    throw new Error(`Evidence contains protected credential material: ${[...new Set(secretFindings)].join(", ")}`)
  }

  const catalog = JSON.parse(await fs.readFile(path.join(root, "evidence-catalog.json"), "utf8")) as {
    scope?: { profiles?: string[]; model?: string; launch_mode?: string; case_count?: number }
    attempts: Array<Attempt>
    leaderboard: Array<Attempt>
    batches: Batch[]
  }
  if (catalog.scope?.model !== model || catalog.scope?.launch_mode !== "mission") {
    throw new Error("Catalog primary model/launch mode does not match the Mission verifier")
  }
  const discoveredAttemptDirectories = [
    ...new Set(
      files
        .filter((file) => ["run-start.json", "result.json", "failure.json"].includes(path.basename(file)))
        .map((file) => path.relative(root, path.dirname(file)).replaceAll("\\", "/")),
    ),
  ].sort()
  const catalogAttemptDirectories = catalog.attempts.map((attempt) => String(attempt.evidence_directory)).sort()
  if (JSON.stringify(discoveredAttemptDirectories) !== JSON.stringify(catalogAttemptDirectories)) {
    throw new Error("Catalog attempts do not cover the exact discovered run directory set")
  }
  const dispositions = JSON.parse(await fs.readFile(path.join(root, "run-dispositions.json"), "utf8")) as {
    runs?: Record<string, { status: string; reason: string }>
  }
  const legacyTraceAttestation = JSON.parse(
    await fs.readFile(path.join(root, "legacy-trace-environment-attestation.json"), "utf8").catch(() => '{"runs":[]}'),
  )
  const legacyTraceAttestationAudit = auditLegacyTraceEnvironmentAttestation(legacyTraceAttestation)
  if ((legacyTraceAttestation.runs?.length ?? 0) > 0 && !legacyTraceAttestationAudit.passed) {
    throw new Error(`Legacy trace environment attestation failed: ${legacyTraceAttestationAudit.violations.join(", ")}`)
  }
  const legacyTraceRunIDs = new Set(legacyTraceAttestationAudit.run_ids)
  for (const runID of legacyTraceRunIDs) {
    const attempt = catalog.attempts.find((candidate) => candidate.run_id === runID)
    if (
      !attempt ||
      dispositions.runs?.[runID]?.status === "invalid_bug" ||
      attempt.permanent_invalidation?.invalid === true ||
      attempt.raw_leaderboard_eligible !== true ||
      attempt.raw_evidence_audit?.trace_scope_audit?.mode !== "legacy_operator_attested_tail_lower_bound"
    ) {
      throw new Error(`Legacy trace attestation references an unknown or permanently invalid run: ${runID}`)
    }
  }
  const independentlyRawEligible: string[] = []
  const independentAttempts: Array<Attempt> = []
  for (const attempt of catalog.attempts) {
    const directory = path.join(root, attempt.evidence_directory)
    if (attempt.evidence_status === "orphan_unsealed") {
      if (attempt.leaderboard_eligible) throw new Error(`Orphan attempt entered leaderboard: ${attempt.run_id}`)
      const started = JSON.parse(await fs.readFile(path.join(directory, "run-start.json"), "utf8"))
      if (started.run?.id !== attempt.run_id)
        throw new Error(`Orphan start receipt identity mismatch: ${attempt.run_id}`)
      independentAttempts.push({
        ...attempt,
        raw_leaderboard_eligible: false,
        leaderboard_eligible: false,
        started_at: started.run.started_at,
        finished_at: null,
        benchmark: started.benchmark,
        opencorvus: started.opencorvus,
      })
      continue
    }
    const names = inventory.names(directory)
    const terminalPath = names.includes("failure.json")
      ? path.join(directory, "failure.json")
      : path.join(directory, "result.json")
    const payload = JSON.parse(await fs.readFile(terminalPath, "utf8")) as Terminal
    const runManifest = await verifyManifest(directory, undefined, undefined)
    const permanentlyInvalid =
      (names.includes("failure.json") && names.includes("result.json")) ||
      names.includes("cleanup-failure.json") ||
      names.includes("evidence-seal-failure.json") ||
      names.some((name) => /^redaction-receipt(?:-\d+)?\.json$/.test(name)) ||
      Boolean(runManifest.redacted_from_manifest_sha256)
    const disposition = dispositions.runs?.[String(payload.run.id)]
    // Recomputed here rather than read from the sealed result: the runner never
    // sealed this audit, and a Host fault that the transcript cannot show must not
    // depend on the runner having thought to record it.
    const [infrastructureSnapshot, infrastructureBoard] = await Promise.all([
      fs
        .readFile(path.join(directory, "runtime-database-snapshot.json"), "utf8")
        .then(JSON.parse)
        .catch(() => undefined),
      fs
        .readFile(path.join(directory, "terminal-board.json"), "utf8")
        .then(JSON.parse)
        .catch(() => undefined),
    ])
    const infrastructureAudit = auditTaskInfrastructureIncidents({
      snapshot: infrastructureSnapshot,
      board: infrastructureBoard,
    })
    const frozenCase = caseSet.cases.find((item) => item.case_index === payload.benchmark?.case_index)
    const cohortIdentityAudit = auditAutomationBenchTerminalCohortIdentity({
      benchmark: payload.benchmark ?? {},
      opencorvus: payload.opencorvus ?? {},
      selectedCase: frozenCase,
      model,
      manifestSHA256: caseSetSHA256,
      manifestCanonicalSHA256: caseSetCanonicalSHA256,
      datasetIndexSHA256: caseSet.selection.dataset_index_sha256,
      caseCount: caseSet.selection.count,
      packageTreeSHA256: caseSet.package_tree_sha256,
      allowIncompleteOfficialIdentity: names.includes("failure.json"),
    })
    const rawEligible =
      names.includes("result.json") &&
      infrastructureAudit.passed &&
      payload.run?.status === "scored" &&
      payload.opencorvus?.launch_mode === "mission" &&
      payload.opencorvus?.mission_outcome_audit?.scored_terminal === true &&
      payload.opencorvus?.terminal_quiescence_audit?.passed === true &&
      payload.opencorvus?.skill?.projection?.passed === true &&
      payload.opencorvus?.skill?.dispatched_coverage?.passed === true &&
      payload.benchmark?.metrics !== null &&
      payload.opencorvus?.source?.worktree_clean === true &&
      cohortIdentityAudit.passed &&
      !permanentlyInvalid &&
      disposition === undefined
    const costEvidence = await inspectAutomationBenchTerminalCostEvidence({
      directory,
      payload,
      isResult: names.includes("result.json"),
      model,
    })
    if (rawEligible && (runManifest.run_id !== payload.run.id || runManifest.run_key !== payload.run.key)) {
      throw new Error(`Raw-eligible run manifest identity mismatch: ${attempt.run_id}`)
    }
    independentAttempts.push({
      ...attempt,
      raw_leaderboard_eligible: rawEligible,
      leaderboard_eligible: rawEligible,
      source_run_status: payload.run.status,
      cohort_identity_audit: cohortIdentityAudit,
      cost_evidence: costEvidence,
      started_at: payload.run.started_at,
      finished_at: payload.run.finished_at ?? payload.run.failed_at ?? null,
      benchmark: payload.benchmark,
      opencorvus: payload.opencorvus,
    })
    if (attempt.raw_leaderboard_eligible !== rawEligible) {
      throw new Error(`Catalog raw eligibility does not match sealed terminal evidence: ${attempt.run_id}`)
    }
    if (JSON.stringify(attempt.cohort_identity_audit) !== JSON.stringify(cohortIdentityAudit)) {
      throw new Error(`Catalog cohort identity does not match sealed terminal evidence: ${attempt.run_id}`)
    }
    if (JSON.stringify(attempt.cost_evidence) !== JSON.stringify(costEvidence)) {
      throw new Error(`Catalog cost evidence does not match sealed terminal evidence: ${attempt.run_id}`)
    }
    if (!rawEligible) continue

    const [
      board,
      receipt,
      transcript,
      missionTranscript,
      taskTranscripts,
      taskInteractions,
      interactions,
      trace,
      eventText,
      ledger,
      scorerReplay,
      sandboxAudit,
      protectedRootAudit,
      skillProjection,
    ] = await Promise.all([
      fs.readFile(path.join(directory, "terminal-board.json"), "utf8").then(JSON.parse),
      fs.readFile(path.join(directory, "mission-receipt.json"), "utf8").then(JSON.parse),
      fs.readFile(path.join(directory, "opencorvus-transcript.json"), "utf8").then(JSON.parse),
      fs.readFile(path.join(directory, "mission-transcript.json"), "utf8").then(JSON.parse),
      fs.readFile(path.join(directory, "task-transcripts.json"), "utf8").then(JSON.parse),
      fs.readFile(path.join(directory, "task-interactions.json"), "utf8").then(JSON.parse),
      fs.readFile(path.join(directory, "opencorvus-interactions.json"), "utf8").then(JSON.parse),
      fs.readFile(path.join(directory, "opencorvus-trace.json"), "utf8").then(JSON.parse),
      fs.readFile(path.join(directory, "automationbench-events.jsonl"), "utf8"),
      fs.readFile(path.join(directory, "provider-usage-ledger.json"), "utf8").then(JSON.parse) as Promise<
        ProviderUsageRow[]
      >,
      fs.readFile(path.join(directory, "scorer-replay-audit.json"), "utf8").then(JSON.parse),
      readSealedSandboxAudit(directory, runManifest.files),
      fs.readFile(path.join(directory, "protected-root-isolation-audit.json"), "utf8").then(JSON.parse),
      fs.readFile(path.join(directory, "skill-projection.json"), "utf8").then(JSON.parse),
    ])
    const profile = payload.opencorvus.profile
    if (receipt.launch_mode !== "mission" || board.launch_mode !== "mission") {
      throw new Error(`Mission launch receipt mismatch: ${attempt.run_id}`)
    }
    const taskBoards = Array.isArray(board.tasks) ? board.tasks : []
    const taskOutcomeAudit = auditMissionOutcome({
      missionRecord: board.mission,
      missionStatus: board.mission_status,
      missionTranscript,
      taskTranscripts: taskBoards.map((task: { task_id: string; board: Board; transcript: TranscriptMessage[] }) => ({
        task_id: task.task_id,
        observation: task.board.observation,
        lifecycle_status: task.board?.task?.status,
        transcript:
          taskTranscripts.find(
            (candidate: { task_id: string; board: Board; transcript: TranscriptMessage[] }) =>
              candidate.task_id === task.task_id,
          )?.transcript ?? [],
      })),
    })
    const missionLineageAudit = auditMissionEvidenceLineage({
      snapshot: infrastructureSnapshot,
      missionID: String(payload.opencorvus.mission_id ?? ""),
      missionSessionID: String(payload.opencorvus.mission_session_id ?? ""),
      taskIDs: Array.isArray(payload.opencorvus.task_ids) ? payload.opencorvus.task_ids.map(String) : [],
      missionTranscript,
      taskTranscripts,
      flattenedTaskTranscript: transcript,
    })
    const missionCollectionsAudit = auditMissionEvidenceCollections({
      snapshot: infrastructureSnapshot,
      missionSessionID: String(payload.opencorvus.mission_session_id ?? ""),
      taskIDs: Array.isArray(payload.opencorvus.task_ids) ? payload.opencorvus.task_ids.map(String) : [],
      taskBoards,
      taskInteractions,
      flattenedInteractions: interactions,
      resultInteractions: Array.isArray(payload.opencorvus.interactions) ? payload.opencorvus.interactions : [],
      providerLedger: ledger,
      taskTrace: trace,
    })
    const promptCompositionAudit = auditTaskBoundPromptCompositionCoverage({
      traceEvents: trace,
      providerRows: ledger,
      missionSessionID: String(payload.opencorvus.mission_session_id ?? ""),
    })
    const traceScopeAudit = auditTaskTraceScopeSeal({
      taskIDs: Array.isArray(payload.opencorvus.task_ids) ? payload.opencorvus.task_ids.map(String) : [],
      traceEvents: trace,
      tracedSessionIDs: missionCollectionsAudit.traced_task_session_ids,
      declaredScope: payload.opencorvus.trace_scope,
      legacyDefaultBoundAttested: legacyTraceRunIDs.has(String(payload.run.id ?? "")),
    })
    const terminalQuiescenceAudit = auditMissionQuiescence({
      missionRecord: board.mission,
      missionStatus: board.mission_status,
      taskBoards,
    })
    const bindingAudit = auditMissionRunBinding({
      resultProfile: profile,
      resultModel: payload.opencorvus.model,
      resultMissionID: payload.opencorvus.mission_id,
      resultMissionSessionID: payload.opencorvus.mission_session_id,
      resultTaskIDs: payload.opencorvus.task_ids,
      wakeRequest: receipt.request,
      wakeResponse: receipt.response,
      missionSession: receipt.mission_session,
      missionRecord: board.mission,
      missionStatus: board.mission_status,
      projectGitInit: receipt.project_git_init,
      taskBoards,
    })
    const skillSeal = await auditSkillEvidenceSeal({
      profile,
      resultSkill: payload.opencorvus.skill,
      projectionFile: skillProjection,
      transcript,
    })
    if (!skillSeal.passed) {
      throw new Error(
        `Experimental Skill evidence seal failed for ${attempt.run_id}: ${skillSeal.violations.join(", ")}`,
      )
    }
    if (!infrastructureAudit.passed) {
      throw new Error(
        `Host recorded a task infrastructure error for ${attempt.run_id}: ${infrastructureAudit.violations.join(", ")}`,
      )
    }
    const { workflowBindings, selectedWorkflowIDs } = missionWorkflowEvidence(taskBoards)
    if (
      !taskOutcomeAudit.passed ||
      !missionLineageAudit.passed ||
      !missionCollectionsAudit.passed ||
      !promptCompositionAudit.passed ||
      JSON.stringify(promptCompositionAudit) !== JSON.stringify(payload.opencorvus.prompt_composition_audit ?? null) ||
      !traceScopeAudit.passed ||
      Number(payload.opencorvus.trace_events ?? -1) !== trace.length ||
      JSON.stringify(taskOutcomeAudit) !== JSON.stringify(payload.opencorvus.mission_outcome_audit ?? null) ||
      !terminalQuiescenceAudit.passed ||
      JSON.stringify(terminalQuiescenceAudit) !==
        JSON.stringify(payload.opencorvus.terminal_quiescence_audit ?? null) ||
      !bindingAudit.passed ||
      JSON.stringify(workflowBindings) !== JSON.stringify(payload.opencorvus.workflow_bindings ?? null) ||
      JSON.stringify(selectedWorkflowIDs) !== JSON.stringify(payload.opencorvus.selected_workflow_ids ?? null)
    ) {
      throw new Error(`Raw Mission/profile/Task/workflow binding mismatch: ${attempt.run_id}`)
    }
    if (digest(String(receipt.request?.text ?? "")) !== payload.benchmark.harness_request_sha256) {
      throw new Error(`Harness request hash mismatch: ${attempt.run_id}`)
    }
    const isolation = auditBenchmarkIsolation([...missionTranscript, ...transcript], {
      protectedPaths: [
        path.dirname(path.dirname(python)),
        sourceData,
        path.join(sourceData, "auth.json"),
        path.join(sourceData, "models.json"),
      ],
      forbiddenMarkers: [
        "/admin/task",
        "/admin/score",
        "task_contract_sha256",
        "automationbench.rubric",
        "task_completed_correctly",
        "assertion_results",
        "automationbench_bridge.py",
        "site-packages/automationbench",
        "opencorvus-home/data/auth.json",
        "opencorvus-home\\data\\auth.json",
      ],
      protectedSecrets,
    })
    if (!isolation.passed) throw new Error(`Evaluator isolation mismatch: ${attempt.run_id}`)
    const restrictedShellAuthority = auditInstalledRestrictedShell({
      caseIndex: payload.benchmark.case_index,
      extendedCount: caseSet.selection.count,
      manifestWrapperSHA256: sandboxAudit.wrapper_sha256,
      installed: restrictedShells,
    })
    if (!restrictedShellAuthority.passed)
      throw new Error("Restricted shell integrity: " + restrictedShellAuthority.violations.join(", "))
    if (
      sandboxAudit.passed !== true ||
      sandboxAudit.boundary !== "linux_mount_namespace_unique_uid_unix_socket" ||
      sandboxAudit.uid !== 60_000 + Number(payload.benchmark.case_index) ||
      sandboxAudit.home !== "private" ||
      sandboxAudit.socket !== "scoped"
    ) {
      throw new Error(`Sandbox isolation mismatch: ${attempt.run_id}`)
    }
    if (
      protectedRootAudit.passed !== true ||
      protectedRootAudit.evidence?.uid !== 0 ||
      protectedRootAudit.evidence?.mode !== "700" ||
      protectedRootAudit.control?.uid !== 0 ||
      protectedRootAudit.control?.mode !== "700"
    ) {
      throw new Error(`Host boundary isolation mismatch: ${attempt.run_id}`)
    }
    const independentReplay = await replayScore(directory, payload, python)
    const scorerReplayEvidenceAudit = auditScorerReplayEvidence({
      sealed: scorerReplay,
      independent: independentReplay,
      exampleID: payload.benchmark.example_id,
    })
    if (!scorerReplayEvidenceAudit.passed) {
      throw new Error(
        `Scorer replay mismatch for ${attempt.run_id}: ${scorerReplayEvidenceAudit.violations.join(", ")}`,
      )
    }
    const events = decodeBenchmarkEvents(eventText)
    const toolAudit = summarizeBenchmarkToolEvents(events)
    if (
      !toolAudit.sequenceValid ||
      toolAudit.scoreEvents !== 1 ||
      toolAudit.attempts !== payload.benchmark.tool_attempts ||
      toolAudit.succeeded !== payload.benchmark.tool_succeeded ||
      toolAudit.failed !== payload.benchmark.tool_failed ||
      payload.benchmark.tool_calls !== payload.benchmark.tool_attempts
    ) {
      throw new Error(`Benchmark event ledger mismatch: ${attempt.run_id}`)
    }
    const usage = summarizeProviderUsageRows(ledger)
    for (const field of [
      "input",
      "output",
      "reasoning",
      "cacheRead",
      "cacheWrite",
      "total",
      "costUSD",
      "pricedCalls",
      "unpricedCalls",
      "modelCalls",
    ]) {
      if (usage[field as keyof typeof usage] !== payload.opencorvus.tokens?.[field as keyof typeof usage]) {
        throw new Error(`Provider ledger mismatch (${field}): ${attempt.run_id}`)
      }
    }
    if (payload.opencorvus.model !== model || !providerUsageMatchesModel(ledger, model).passed) {
      throw new Error(`Provider ledger identity mismatch: ${attempt.run_id}`)
    }
    independentlyRawEligible.push(String(attempt.run_id))
  }

  const verifiedBatches = await Promise.all(
    batchArtifactFiles
      .filter((file) => file.endsWith("-plan.json"))
      .map(async (planPath) => {
        const planBytes = await fs.readFile(planPath)
        const plan = JSON.parse(planBytes.toString("utf8"))
        const identity = decodeBatchArtifact(path.basename(planPath), caseSet.selection.count)
        if (identity?.kind !== "plan" || identity.index !== plan.batch_index || identity.runID !== plan.batch_run_id)
          throw new Error("Batch plan and manifest identity disagree")
        const prefix = planPath.slice(0, -"-plan.json".length)
        const receipt = await readBatchReceipt(planPath, identity, caseSet.selection.count)
        const planSchemaAudit = auditAutomationBenchBatchPlanSchema(plan)
        if (!planSchemaAudit.passed) {
          const planSHA256 = digest(planBytes)
          const exclusion = auditExcludedWrongExperimentBatch({
            plan,
            receipt,
            attempts: independentAttempts,
            dispositions: dispositions.runs ?? {},
            model,
            planSHA256,
          })
          if (!exclusion.passed) {
            throw new Error(`Batch plan schema mismatch (${planSchemaAudit.reason}): ${plan.batch_run_id}`)
          }
          return {
            batchRunID: plan.batch_run_id,
            profiles: plan.profiles as string[],
            planSHA256,
            receipt,
            audit: {
              passed: false,
              status: "excluded_wrong_experiment",
              reasons: ["wrong_test_set_repetition"],
              eligible_run_ids: [],
              sealing_run_ids: [],
              adopted_run_ids: [],
            },
            referencedRunIDs: new Set<string>(),
            eligibleRunIDs: new Set<string>(),
            adoptedRunIDs: [] as string[],
          }
        }
        if (plan.model !== model || plan.launch_mode !== "mission") {
          throw new Error(`Batch plan model/launch mode mismatch: ${plan.batch_run_id}`)
        }
        const waveCompletion = await fs
          .readFile(`${prefix}-wave-1-complete.json`, "utf8")
          .then(JSON.parse)
          .catch(() => undefined)
        const planSHA256 = digest(planBytes)
        const audit = auditBatchEvidence({ plan, receipt, waveCompletion, attempts: independentAttempts, planSHA256 })
        return {
          batchRunID: plan.batch_run_id,
          profiles: plan.profiles as string[],
          planSHA256,
          receipt,
          audit,
          referencedRunIDs: new Set(reusableBatchCandidateRunIDs(audit)),
          eligibleRunIDs: new Set((audit.eligible_run_ids ?? []).map(String)),
          adoptedRunIDs: (audit.adopted_run_ids ?? []).map(String),
        }
      }),
  )
  if (verifiedBatches.length !== (catalog.batches ?? []).length) throw new Error("Catalog batch index is incomplete")
  for (let pass = 0; pass < verifiedBatches.length; pass++) {
    let changed = false
    for (const batch of verifiedBatches.filter((item) => item.audit.passed === true && item.adoptedRunIDs.length > 0)) {
      const dependenciesPassed = batch.adoptedRunIDs.every((runID) =>
        verifiedBatches.some(
          (candidate) => candidate.batchRunID !== batch.batchRunID && candidate.referencedRunIDs.has(runID),
        ),
      )
      if (!dependenciesPassed) {
        batch.audit = {
          ...batch.audit,
          passed: false,
          status: "invalid",
          reasons: [...batch.audit.reasons, "preexisting_run_not_independently_sealed"],
        }
        changed = true
      }
    }
    if (!changed) break
  }
  const independentlyEligible = independentlyRawEligible
    .filter((runID) =>
      verifiedBatches.some(
        (batch) =>
          batch.audit.passed === true &&
          (AUTOMATIONBENCH_SETTLED_BATCH_STATUSES as readonly string[]).includes(String(batch.audit.status)) &&
          batch.eligibleRunIDs.has(runID),
      ),
    )
    .sort()
  const declaredEligible = catalog.leaderboard.map((attempt) => String(attempt.run_id)).sort()
  if (JSON.stringify(independentlyEligible) !== JSON.stringify(declaredEligible)) {
    throw new Error("Catalog leaderboard does not equal independently verified eligible attempts")
  }
  for (const attempt of catalog.attempts) {
    const expected = independentlyEligible.includes(String(attempt.run_id))
    if (attempt.leaderboard_eligible !== expected)
      throw new Error(`Catalog final eligibility mismatch: ${attempt.run_id}`)
  }
  const batchRedactionAudits = await Promise.all(
    batchArtifactFiles
      .filter((file) => file.endsWith("-redaction-receipt.json"))
      .map(async (redactionPath) => {
        const redactionFileName = path.basename(redactionPath)
        const targetFileName = redactionFileName.replace(/-redaction-receipt\.json$/, "-receipt.json")
        const targetPath = path.join(path.dirname(redactionPath), targetFileName)
        return auditBatchReceiptRedaction({
          caseCount: caseSet.selection.count,
          redactionFileName,
          redactionReceipt: JSON.parse(await fs.readFile(redactionPath, "utf8")),
          targetFileName,
          targetBytes: await fs.readFile(targetPath),
        })
      }),
  )
  if (batchRedactionAudits.some((audit) => !audit.passed)) {
    throw new Error("Batch receipt redaction chain did not reconcile")
  }
  const expectedPaperPaths = [
    ...caseSetArtifactNames,
    "run-dispositions.json",
    ...(legacyTraceRunIDs.size > 0 ? ["legacy-trace-environment-attestation.json"] : []),
    "evidence-catalog.json",
    "leaderboard.md",
    ...batchArtifactFiles.map((file) => path.relative(root, file).replaceAll("\\", "/")),
    ...catalog.leaderboard.flatMap((record) => [
      `${record.evidence_directory}/result.json`,
      `${record.evidence_directory}/evidence-manifest.json`,
    ]),
  ].sort()
  const declaredPaperPaths = paperManifest.files.map((item) => item.path).sort()
  if (JSON.stringify(expectedPaperPaths) !== JSON.stringify(declaredPaperPaths)) {
    throw new Error("Paper artifact manifest does not cover the exact expected paper file set")
  }
  if (finalMode) {
    if (JSON.stringify([...(catalog.scope?.profiles ?? [])].sort()) !== JSON.stringify([...finalProfiles].sort())) {
      throw new Error("Final verifier profiles do not match the catalog primary profile scope")
    }
    if (catalog.scope?.case_count !== caseSet.selection.count) {
      throw new Error("Final verifier case count does not match the catalog scope")
    }
    const selectedRows = catalog.attempts.filter(
      (attempt) =>
        finalProfiles.includes(attempt.opencorvus?.profile) &&
        attempt.benchmark?.repetition === 1 &&
        attempt.cohort_identity_audit?.passed === true &&
        attempt.finished_at !== null,
    )
    if (selectedRows.length !== finalProfiles.length * caseSet.selection.count) {
      throw new Error(
        `Final matrix requires exactly ${finalProfiles.length * caseSet.selection.count} terminal selected-profile trials`,
      )
    }
    const missingBatchProfiles = missingCompletedBatchProfileReceipts({
      batches: verifiedBatches,
      batchIndexes: Array.from({ length: caseSet.selection.count / 5 }, (_, index) => index + 1),
      profiles: finalProfiles,
    })
    if (missingBatchProfiles.length > 0) {
      throw new Error(
        `Final matrix requires completed receipts for: ${missingBatchProfiles
          .map((slot) => `batch ${slot.batch_index} ${slot.profile}`)
          .join(", ")}`,
      )
    }
    for (const profile of finalProfiles) {
      const rows = selectedRows.filter((attempt) => attempt.opencorvus?.profile === profile)
      const indexes = rows
        .map((attempt) => attempt.benchmark?.case_index)
        .sort((left, right) => Number(left) - Number(right))
      const expected = Array.from({ length: caseSet.selection.count }, (_, index) => index + 1)
      if (rows.length !== caseSet.selection.count || JSON.stringify(indexes) !== JSON.stringify(expected)) {
        throw new Error(
          `Final ${profile} matrix does not cover exact cases 1 through ${caseSet.selection.count} at repetition 1`,
        )
      }
    }
  }
  process.stdout.write(
    JSON.stringify({
      ok: true,
      mode: finalMode ? "final" : "development",
      attempts: catalog.attempts.length,
      eligible: declaredEligible.length,
      paper_files: paperManifest.files.length,
    }) + "\n",
  )
}

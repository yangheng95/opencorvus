import type { TranscriptMessage, SkillCoverage, SkillReceipt } from "./evidence-model"
import { shellCommandInvocations } from "../../../src/permission/shell-scope"
import { normalizeAuditPath } from "./isolation"

export const AUTOMATIONBENCH_SKILL_NAME = "automationbench-api"
export const AUTOMATIONBENCH_SKILL_REF = `default/skill/${AUTOMATIONBENCH_SKILL_NAME}`

export type SkillMountMatrix = {
  active_profile?: unknown
  projection_hash?: unknown
  skills?: Array<{ ref?: unknown; name?: unknown; location?: unknown; projection_source?: unknown }>
  agents?: Array<{
    agent_id?: unknown
    base_role?: unknown
    skill_mountable?: unknown
    skill_tool_available?: unknown
  }>
  matrix?: Array<{
    agent_id?: unknown
    grants?: Array<{ ref?: unknown; effective?: unknown; enabled?: unknown; reason?: unknown }>
  }>
}

/**
 * The experimental Skill is a project-local Skill, and a projected Expert Squad agent only sees the
 * Skills its manifest grants plus explicit operator mounts. Declaring `skill.enabled` in the result
 * without measuring the projection is a self-report: the first five-case wave wrote it while every
 * Agent's `skill` call returned zero matches. This audits the Host's own mount matrix instead.
 */
export function auditSkillProjection(input: {
  profile: string
  matrix: SkillMountMatrix
  skillName?: string
  skillRef?: string
  expectedLocation?: string
  expectedSHA256?: string
  poolSHA256?: string
}) {
  const skillName = input.skillName ?? AUTOMATIONBENCH_SKILL_NAME
  const skillRef = input.skillRef ?? AUTOMATIONBENCH_SKILL_REF
  const grantsByAgent = new Map(
    (input.matrix.matrix ?? []).map((row) => [
      String(row.agent_id ?? ""),
      (row.grants ?? []).find((grant) => grant.ref === skillRef),
    ]),
  )
  const pool = (input.matrix.skills ?? []).find((skill) => skill.ref === skillRef)
  const requiredAgentIDs = automationBenchSkillAgentIDs(input.profile)
  const requiredAgents = new Set(requiredAgentIDs)
  const observedAgents = new Set((input.matrix.agents ?? []).map((agent) => String(agent.agent_id ?? "")))
  const mounted: string[] = []
  const unmountable: Array<{ agent_id: string; base_role: string; reason: string }> = []
  const violations: string[] = []
  for (const agent of input.matrix.agents ?? []) {
    const agentID = String(agent.agent_id ?? "")
    const baseRole = String(agent.base_role ?? "")
    const grant = grantsByAgent.get(agentID)
    if (!requiredAgents.has(agentID)) {
      if (grant?.effective === true) violations.push(`unexpected_effective:${agentID}`)
      unmountable.push({
        agent_id: agentID,
        base_role: baseRole,
        reason: "profile_role_not_skill_owner",
      })
      continue
    }
    if (agent.skill_mountable !== true || agent.skill_tool_available !== true) {
      violations.push(
        agent.skill_mountable !== true
          ? `required_agent_not_mountable:${agentID}`
          : `required_agent_skill_tool_unavailable:${agentID}`,
      )
      unmountable.push({
        agent_id: agentID,
        base_role: baseRole,
        reason: agent.skill_mountable !== true ? "base_role_not_skill_mountable" : "skill_tool_not_projected",
      })
      continue
    }
    if (grant?.effective !== true) {
      violations.push(`not_effective:${agentID}`)
      continue
    }
    if (grant.enabled !== true) {
      violations.push(`not_enabled:${agentID}:${String(grant.reason ?? "unknown")}`)
      continue
    }
    mounted.push(agentID)
  }
  for (const agentID of requiredAgentIDs) {
    if (!observedAgents.has(agentID)) violations.push(`required_agent_missing:${agentID}`)
  }
  if (input.matrix.active_profile !== input.profile) violations.push("profile_mismatch")
  if (!pool) violations.push("skill_absent_from_pool")
  else {
    if (pool.name !== skillName) violations.push("pool_name_mismatch")
    if (pool.projection_source !== "default") violations.push("pool_not_project_installed")
    if (
      input.expectedLocation &&
      normalizeAuditPath(String(pool.location ?? "")) !== normalizeAuditPath(input.expectedLocation)
    ) {
      violations.push("pool_location_mismatch")
    }
  }
  if (mounted.length === 0) violations.push("no_agent_mounted")
  if (input.expectedSHA256 && input.poolSHA256 && input.expectedSHA256 !== input.poolSHA256) {
    violations.push("skill_content_mismatch")
  }
  return {
    passed: violations.length === 0,
    skill_name: skillName,
    skill_ref: skillRef,
    profile: input.profile,
    required_agents: requiredAgentIDs,
    projection_hash: typeof input.matrix.projection_hash === "string" ? input.matrix.projection_hash : null,
    mounted_agents: mounted.sort(),
    unmountable_agents: unmountable.sort((left, right) => left.agent_id.localeCompare(right.agent_id)),
    violations,
  }
}

export function automationBenchSkillAgentIDs(profile: string): string[] {
  if (profile === "base") return [SCHEDULER_AGENT_ID, "base-developer", "base-planner", "base-tester"]
  if (profile === "advanced") {
    return [
      SCHEDULER_AGENT_ID,
      "requirement-engineer",
      "solution-architect",
      "source-investigator",
      "implementation-engineer",
      "test-engineer",
    ]
  }
  return []
}

export const SCHEDULER_AGENT_ID = "orchestrator"

/**
 * The pre-Task projection audit can only speak about agents the Host's mount matrix listed. When
 * `SkillMount.matrix()` omitted scheduler-only `universal-build`, the audit reported a passing
 * projection while the worker that actually performed every Advanced mutation searched an empty
 * Skill surface — a false positive that survived two sealed runs.
 *
 * This closes that class of gap from the other side, against evidence rather than against the same
 * matrix: every Agent Session owner the sealed transcript shows dispatched must be accounted for by
 * the projection audit, either as mounted or as explicitly unmountable. Internal same-Session helper
 * Turns retain their physical Agent identity for usage, Skill-load, and client-order evidence, but
 * their evidenced `sessionAgentID` remains the dispatch owner. Every mounted Agent Session that
 * actually produces an assistant Message also gets an explicit runtime-adherence outcome for the
 * exact Skill load, and every real benchmark-client Bash invocation gets an ordering outcome in the
 * same Session. Projection, runtime load, and operational ordering remain three independently
 * measured facts; natural model non-adherence is reported without discarding its official score.
 */
/**
 * Accept a sealed run's Skill evidence.
 *
 * The catalog and the independent verifier each used to hand-roll this comparison, which is how the
 * runner drifted away from both: a mis-targeted edit wrote `dispatched_coverage` into
 * `skill-projection.json` and left `result.json` without it, and nothing failed until a real batch
 * would have been rejected wholesale. One predicate, recomputed from raw evidence and required to
 * agree with both receipts, is the seam that keeps runner and checker from disagreeing silently.
 * Projection coverage is a stable seal contract. Runtime adherence is a diagnostic derived from
 * the raw transcript under the current client detector; improving that detector or correcting who
 * must load a Skill cannot retroactively invalidate an otherwise immutable official score.
 */
export async function auditSkillEvidenceSeal(input: {
  profile: unknown
  resultSkill: SkillReceipt | undefined
  projectionFile: { matrix: SkillMountMatrix; profile: string; skill: SkillReceipt }
  transcript: TranscriptMessage[]
}) {
  const projection = auditSkillProjection({
    profile: String(input.profile ?? ""),
    matrix: input.projectionFile?.matrix ?? {},
  })
  const coverage = await auditDispatchedSkillCoverage({ projection, transcript: input.transcript })
  const same = (left: unknown, right: unknown) => JSON.stringify(left) === JSON.stringify(right ?? null)
  const stableCoverage = (value?: SkillCoverage) => ({
    passed: value?.passed,
    dispatched_agents: value?.dispatched_agents,
    uncovered_agents: value?.uncovered_agents,
    dispatched_owner_sessions: value?.dispatched_owner_sessions,
    violations: value?.violations,
  })
  const receiptCoverage = input.projectionFile?.skill?.dispatched_coverage
  const resultCoverage = input.resultSkill?.dispatched_coverage
  const violations: string[] = []
  if (!projection.passed) violations.push("projection_failed")
  if (!coverage.passed) violations.push(...coverage.violations.map((violation) => `coverage:${violation}`))
  if (input.projectionFile?.profile !== input.profile) violations.push("receipt_profile_mismatch")
  if (input.projectionFile?.skill?.name !== input.resultSkill?.name) violations.push("skill_name_mismatch")
  if (!same(projection, input.projectionFile?.skill?.projection)) violations.push("receipt_projection_mismatch")
  if (!same(projection, input.resultSkill?.projection)) violations.push("result_projection_mismatch")
  if (!same(stableCoverage(coverage), stableCoverage(receiptCoverage))) violations.push("receipt_coverage_mismatch")
  if (!same(receiptCoverage, resultCoverage)) violations.push("result_coverage_mismatch")
  return { passed: violations.length === 0, projection, coverage, violations }
}

export async function auditDispatchedSkillCoverage(input: {
  projection: {
    skill_name?: string
    mounted_agents: string[]
    unmountable_agents: Array<{ agent_id: string }>
  }
  transcript: TranscriptMessage[]
}) {
  const skillName = input.projection.skill_name ?? AUTOMATIONBENCH_SKILL_NAME
  const mounted = new Set(input.projection.mounted_agents)
  const accounted = new Set([
    ...input.projection.mounted_agents,
    ...input.projection.unmountable_agents.map((agent) => agent.agent_id),
  ])
  const dispatchAgentID = (message: TranscriptMessage) => {
    const sessionAgentID = message.info?.sessionAgentID
    if (typeof sessionAgentID === "string" && sessionAgentID.length > 0) return sessionAgentID
    return message.info?.agent
  }
  const dispatched = [
    ...new Set(
      input.transcript
        .map(dispatchAgentID)
        .filter((agent): agent is string => typeof agent === "string" && agent.length > 0),
    ),
  ].sort()
  const uncovered = dispatched.filter((agent) => !accounted.has(agent))
  const ownerSessions = new Map<string, { agent_id: string; session_id: string }>()
  const successfulLoads: Array<{
    agent_id: string
    session_id: string
    message_index: number
    part_index: number
  }> = []
  const clientAttempts: Array<{
    agent_id: string
    session_id: string | null
    message_index: number
    part_index: number
    status: string | null
  }> = []
  const unparsedBashCommands: Array<{
    agent_id: string
    session_id: string | null
    message_index: number
    part_index: number
    status: string | null
  }> = []
  const missingSessionIDs: Array<{ agent_id: string; message_index: number }> = []

  const sessionID = (message: TranscriptMessage) => {
    const value = message.info?.sessionID
    return typeof value === "string" && value.length > 0 ? value : null
  }
  const invokesBenchmarkClient = async (toolInput: { command?: string; script?: string }) => {
    const command = toolInput.command
    if (typeof command !== "string") return false
    const invocations = await shellCommandInvocations(command)
    return invocations.some(({ executable, arguments: args }) => {
      const interpreter = executable.split(/[\\/]/).at(-1) ?? ""
      if (!/^python(?:3(?:\.\d+)?)?(?:\.exe)?$/.test(interpreter)) return false
      let index = 0
      while ((args[index] ?? "").startsWith("-")) {
        const option = args[index++]!
        if (option === "-c" || option === "-m") return false
        if (option === "-W" || option === "-X" || option === "--check-hash-based-pycs") index += 1
        if (option === "--") break
      }
      return (args[index] ?? "").split(/[\\/]/).at(-1) === "automationbench_tool.py"
    })
  }

  for (const [messageIndex, message] of input.transcript.entries()) {
    const agentID = message.info?.agent
    if (typeof agentID !== "string" || agentID.length === 0) continue
    const currentSessionID = sessionID(message)
    if (message.info?.role === "assistant" && mounted.has(agentID)) {
      if (currentSessionID) {
        ownerSessions.set(`${agentID}\u0000${currentSessionID}`, {
          agent_id: agentID,
          session_id: currentSessionID,
        })
      } else {
        missingSessionIDs.push({ agent_id: agentID, message_index: messageIndex })
      }
    }
    for (const [partIndex, part] of (message.parts ?? []).entries()) {
      if (part.type !== "tool") continue
      const state = part.state && typeof part.state === "object" ? part.state : {}
      const toolInput = state.input && typeof state.input === "object" ? state.input : {}
      if (part.tool === "skill" && toolInput.name === skillName && state.status === "completed" && currentSessionID) {
        successfulLoads.push({
          agent_id: agentID,
          session_id: currentSessionID,
          message_index: messageIndex,
          part_index: partIndex,
        })
      }
      if (part.tool === "bash") {
        try {
          if (await invokesBenchmarkClient(toolInput)) {
            clientAttempts.push({
              agent_id: agentID,
              session_id: currentSessionID,
              message_index: messageIndex,
              part_index: partIndex,
              status: typeof state.status === "string" ? state.status : null,
            })
          }
        } catch {
          unparsedBashCommands.push({
            agent_id: agentID,
            session_id: currentSessionID,
            message_index: messageIndex,
            part_index: partIndex,
            status: typeof state.status === "string" ? state.status : null,
          })
        }
      }
    }
  }

  const loadBefore = (attempt: (typeof clientAttempts)[number]) =>
    successfulLoads.some(
      (load) =>
        load.agent_id === attempt.agent_id &&
        load.session_id === attempt.session_id &&
        (load.message_index < attempt.message_index ||
          (load.message_index === attempt.message_index && load.part_index < attempt.part_index)),
    )
  const clientOwnerSessions = new Map<string, { agent_id: string; session_id: string }>()
  for (const attempt of clientAttempts) {
    if (!mounted.has(attempt.agent_id) || !attempt.session_id) continue
    clientOwnerSessions.set(`${attempt.agent_id}\u0000${attempt.session_id}`, {
      agent_id: attempt.agent_id,
      session_id: attempt.session_id,
    })
  }
  const missingLoads = [...clientOwnerSessions.values()]
    .filter(
      (owner) =>
        !successfulLoads.some((load) => load.agent_id === owner.agent_id && load.session_id === owner.session_id),
    )
    .sort(
      (left, right) => left.agent_id.localeCompare(right.agent_id) || left.session_id.localeCompare(right.session_id),
    )
  const clientBeforeLoad = clientAttempts.filter((attempt) => mounted.has(attempt.agent_id) && !loadBefore(attempt))
  const unmountedClientAttempts = clientAttempts.filter((attempt) => !mounted.has(attempt.agent_id))
  const violations = [
    ...uncovered.map((agent) => `uncovered_agent:${agent}`),
    ...missingSessionIDs.map((item) => `missing_session_id:${item.agent_id}:${item.message_index}`),
  ]
  const adherenceViolations = [
    ...unparsedBashCommands.map(
      (item) =>
        `bash_parse_incomplete:${item.agent_id}:${item.session_id ?? "unknown"}:${item.message_index}:${item.part_index}`,
    ),
    ...missingLoads.map((item) => `missing_skill_load:${item.agent_id}:${item.session_id}`),
    ...clientBeforeLoad.map(
      (item) =>
        `client_before_skill_load:${item.agent_id}:${item.session_id ?? "unknown"}:${item.message_index}:${item.part_index}`,
    ),
    ...unmountedClientAttempts.map(
      (item) =>
        `client_by_unmounted_agent:${item.agent_id}:${item.session_id ?? "unknown"}:${item.message_index}:${item.part_index}`,
    ),
  ]
  return {
    passed: violations.length === 0,
    runtime_adherence_passed: adherenceViolations.length === 0,
    dispatched_agents: dispatched,
    uncovered_agents: uncovered,
    dispatched_owner_sessions: [...ownerSessions.values()].sort(
      (left, right) => left.agent_id.localeCompare(right.agent_id) || left.session_id.localeCompare(right.session_id),
    ),
    successful_skill_loads: successfulLoads,
    benchmark_client_attempts: clientAttempts,
    unparsed_bash_commands: unparsedBashCommands,
    missing_skill_loads: missingLoads,
    client_before_skill_load: clientBeforeLoad,
    unmounted_client_attempts: unmountedClientAttempts,
    violations,
    runtime_adherence_violations: adherenceViolations,
  }
}

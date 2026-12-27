import { isOriginalUserMessage, isUserTextPart } from "@opencorvus-ai/util/conversation-history"
import { currentEvidence, evidenceProjection } from "./evidence-projection"
import { releaseRequirements } from "./operator-policy"
import { verifyWorkspace } from "./verifiers/workspace"
import { VerifierRegistry } from "./verifiers/registry"
import { Database, sql } from "@/storage/db"
import type { FrozenWorkspace } from "@/snapshot/materialize"
import { initialMemoryRef } from "./replay-memory"
import { RsiDomainError, rsiScopeKey, type RsiEvalBucket, type RsiScope } from "./types"

import type z from "zod"
import type { VerifierSpecSchema, RsiQualificationSchema } from "./types"
export type VerifierSpec = z.infer<typeof VerifierSpecSchema>
export interface CapsuleRevision {
  id: string
  familyID: string
  domain?: z.infer<typeof import("./types").RsiDomainSchema>
  scopeKey: string
  revision: number
  bucket: RsiEvalBucket
  sourceOccurrenceIDs: string[]
  sourceEvidenceRefs: string[]
  initialSessionMemory?: ReturnType<typeof initialMemoryRef>
  workspace: FrozenWorkspace
  transition?: ArtifactTransition
  modelFamily: string
  agentID: string
  turns: { text: string; requiredReplyRef?: string }[]
  execution?:
    | { kind: "task"; productPillar: "code" | "work"; title: string; promptProfile: string; packageDigest: string }
    | { kind: "mission"; productPillar: "code" | "work"; title: string; expertSquadIDs: string[] }
  verifier: VerifierSpec
  long?: boolean
  state: "draft" | "eligible" | "quarantined" | "retired"
  expiresAt: number
}

interface ArtifactTransition {
  before: string
  after: FrozenWorkspace
  failure: Awaited<ReturnType<typeof verifyWorkspace>>
  success: Awaited<ReturnType<typeof verifyWorkspace>>
}
export namespace EvalBank {
  // The caller's observation is aliased as o. A task may finish on a later
  // control ingress, after the requested artifact has already been written.
  export const initialWorkspace = sql`(
    SELECT json_extract(w.payload,'$.workspace') FROM session_event w
    WHERE w.session_id=json_extract(o.request,'$.sessionID') AND w.kind='session_control'
      AND json_extract(w.payload,'$.control_kind')='rsi_workspace'
      AND w.seq BETWEEN json_extract(o.result,'$.from_seq') AND json_extract(o.result,'$.through_seq')
      AND (json_extract(o.request,'$.kind')!='session' OR w.ref_id=json_extract(o.request,'$.userMessageID'))
    ORDER BY w.seq LIMIT 1
  )`

  // Terminal workspace frozen immediately before the final assistant delivery committed.
  export const finalWorkspace = sql`(
    SELECT json_extract(w.payload,'$.workspace') FROM session_event w
    WHERE w.session_id=json_extract(o.request,'$.sessionID') AND w.kind='session_control'
      AND json_extract(w.payload,'$.control_kind')='rsi_workspace_final'
      AND w.seq BETWEEN json_extract(o.result,'$.from_seq') AND json_extract(o.result,'$.through_seq')
      AND (json_extract(o.request,'$.terminalAssistantMessageID') IS NULL OR w.ref_id=json_extract(o.request,'$.terminalAssistantMessageID'))
    ORDER BY w.seq DESC LIMIT 1
  )`

  export function assign(db: Database.TxOrDb, id: string, bucket: RsiEvalBucket) {
    db.run(sql`INSERT INTO rsi_family(id,bucket) VALUES(${id},${bucket}) ON CONFLICT DO NOTHING`)
    const family = db.get<{ bucket: RsiEvalBucket }>(sql`SELECT bucket FROM rsi_family WHERE id=${id}`)!
    if (family.bucket !== bucket) throw new RsiDomainError("holdout_family_exposed")
    return family
  }
  export function validate(spec: VerifierSpec) {
    VerifierRegistry.validate(spec)
  }
  export async function checkTransition(
    key: string,
    request: z.infer<typeof RsiQualificationSchema>,
    signal: AbortSignal,
    operationID?: string,
  ): Promise<ArtifactTransition | undefined> {
    const spec = request.verifier
    validate(spec)
    if (spec.kind !== "workspace" || spec.proof !== "snapshot_transition") return
    const first = request.sourceOccurrenceIDs[0]!,
      last = request.sourceOccurrenceIDs.at(-1)!
    const source = Database.use((db) =>
      db.get<{ workspace: string | null; finalWorkspace: string | null; directory: string }>(sql`
      SELECT ${initialWorkspace} workspace,
        (SELECT json_extract(w.payload,'$.workspace') FROM session_event w
         WHERE w.session_id=json_extract(b.request,'$.sessionID') AND w.kind='session_control'
           AND json_extract(w.payload,'$.control_kind')='rsi_workspace_final'
           AND w.seq BETWEEN json_extract(b.result,'$.from_seq') AND json_extract(b.result,'$.through_seq')
           AND w.ref_id=${spec.successRef}
         ORDER BY w.seq DESC LIMIT 1) finalWorkspace,
        p.worktree directory FROM rsi_operation o
      JOIN rsi_operation b ON b.scope_key=o.scope_key AND json_extract(o.request,'$.sessionID')=json_extract(b.request,'$.sessionID')
      JOIN project p ON o.scope_key='project:'||p.id
      WHERE o.kind='observe' AND b.kind='observe' AND o.idem=${first} AND b.idem=${last}
        AND (${key}='global' OR o.scope_key=${key}) AND p.replay_run_id IS NULL
        AND json_extract(b.request,'$.terminalAssistantMessageID')=${spec.successRef}
        AND json_extract(b.result,'$.terminal') IN ('completed','accepted','resolved')`),
    )
    const before: FrozenWorkspace | undefined = source?.workspace ? JSON.parse(source.workspace) : undefined
    const after: FrozenWorkspace | undefined = source?.finalWorkspace ? JSON.parse(source.finalWorkspace) : undefined
    if (!source) {
      throw new RsiDomainError(
        "invalid_oracle",
        {},
        `successRef "${spec.successRef}" did not match the terminal assistant delivery message (replaySources.delivery) for sourceOccurrenceIDs.`,
      )
    }
    if (!before || before.snapshotTreeOID !== spec.failureRef) {
      throw new RsiDomainError(
        "invalid_oracle",
        {},
        `failureRef "${spec.failureRef}" did not match the frozen initial workspace snapshot tree OID (replaySources.initialTree).`,
      )
    }
    if (!after || after.projectID !== before.projectID) throw new RsiDomainError("workspace_unreproducible")
    const [{ Snapshot }, { runWithIndependentProjectIdentity }] = await Promise.all([
      import("@/snapshot"),
      import("@/project/independent-project-identity"),
    ])
    const ownerPrefix = operationID ? `check-${operationID}` : `check-${crypto.randomUUID()}`
    return runWithIndependentProjectIdentity({
      directory: source.directory,
      fn: async () => {
        const check = async (snapshot: FrozenWorkspace, phase: "before" | "after") => {
          const workspace = await Snapshot.materialize(snapshot, `${ownerPrefix}-${phase}`, signal)
          try {
            return await verifyWorkspace(workspace.root, spec)
          } finally {
            await workspace.dispose()
          }
        }
        const failure = await check(before, "before")
        const success = await check(after, "after")
        if (failure.pass) {
          throw new RsiDomainError(
            "invalid_oracle",
            {},
            `expectedArtifactRefs already passed on failureRef snapshot "${spec.failureRef}"; expected failure before the transition.`,
          )
        }
        if (!success.pass) {
          throw new RsiDomainError(
            "invalid_oracle",
            {},
            `expectedArtifactRefs did not pass on successRef delivery "${spec.successRef}".`,
          )
        }
        return { before: spec.failureRef, after, failure, success }
      },
    })
  }

  export function fromOccurrence(
    db: Database.TxOrDb,
    key: string,
    request: z.infer<typeof RsiQualificationSchema>,
    transition?: ArtifactTransition,
  ) {
    const turns: CapsuleRevision["turns"] = []
    const spec = request.verifier
    let checkedRecovery = false
    const sourceEvidenceRefs: string[] = []
    let workspace: FrozenWorkspace | undefined,
      agentID: string | undefined,
      modelFamily: string | undefined,
      sessionID: string | undefined
    let previous = 0
    let initialSessionMemory: CapsuleRevision["initialSessionMemory"]
    let execution: CapsuleRevision["execution"]
    for (const id of request.sourceOccurrenceIDs) {
      const receipt = db.all<{
        message: string
        session: string
        input: string
        terminal: string | null
        kind: string
        taskID: string | null
        agent: string
        family: string
        start: number
        end: number
        workspace: string | null
      }>(sql`
    SELECT s.id session,u.data message,u.id input,json_extract(o.request,'$.kind') kind,json_extract(o.request,'$.taskID') taskID,json_extract(o.request,'$.terminalAssistantMessageID') terminal,json_extract(u.data,'$.agent') agent,json_extract(p.payload,'$.model_family') family,
      json_extract(o.result,'$.from_seq') start,json_extract(o.result,'$.through_seq') end,
      ${initialWorkspace} workspace
    FROM rsi_operation o JOIN session s ON s.id=json_extract(o.request,'$.sessionID')
    JOIN session_event user_event ON user_event.session_id=s.id AND user_event.kind='user_input'
      AND user_event.seq BETWEEN json_extract(o.result,'$.from_seq') AND json_extract(o.result,'$.through_seq')
      AND (json_extract(o.request,'$.kind') IN ('task','mission') OR user_event.ref_id=json_extract(o.request,'$.userMessageID'))
    JOIN message u ON u.session_id=s.id AND u.id=user_event.ref_id
    JOIN session_event p ON p.session_id=s.id AND p.kind='session_control' AND json_extract(p.payload,'$.control_kind')='genome_pin'
    WHERE o.idem=${id} AND o.kind='observe' AND (${key}='global' OR o.scope_key=${key}) AND o.scope_key='project:'||s.project_id AND s.project_id=json_extract(o.request,'$.projectID')
     AND coalesce(json_extract(o.result,'$.terminal'),'completed') IN ('resolved','accepted','completed')
     AND json_extract(s.metadata,'$.rsiRunID') IS NULL ORDER BY user_event.seq`)
        .find(row => isOriginalUserMessage(JSON.parse(row.message)))
      if (
        !receipt ||
        receipt.start <= previous ||
        (sessionID && sessionID !== receipt.session) ||
        (modelFamily && modelFamily !== receipt.family) ||
        (agentID && agentID !== receipt.agent)
      )
        throw new RsiDomainError("invalid_request")
      if (receipt.kind === "task") {
        const task = db.get<{
          title: string
          productPillar: "code" | "work"
          promptProfile: string
          packageDigest: string
        }>(sql`
          SELECT t.title,t.product_pillar productPillar,json_extract(a.payload,'$.package_revision.id') promptProfile,
          json_extract(a.payload,'$.package_revision.package_digest') packageDigest FROM engine_task t
          JOIN engine_artifact a ON a.task_id=t.id AND a.kind='task_package_revision_binding'
          WHERE t.id=${receipt.taskID} AND (t.attachments IS NULL OR json_array_length(t.attachments)=0)`)
        if (!task || request.sourceOccurrenceIDs.length !== 1) throw new RsiDomainError("workspace_unreproducible")
        execution = { kind: "task", ...task }
      }
      if (receipt.kind === "mission") {
        const mission = db.get<{ title: string; productPillar: "code" | "work"; squads: string }>(sql`
          SELECT title,json_extract(metadata,'$.mission.productPillar') productPillar,
          json_extract(metadata,'$.mission.visibleExpertSquadIDs') squads FROM session WHERE id=${receipt.session}`)
        if (!mission || request.sourceOccurrenceIDs.length !== 1) throw new RsiDomainError("workspace_unreproducible")
        execution = {
          kind: "mission",
          title: mission.title,
          productPillar: mission.productPillar,
          expertSquadIDs: JSON.parse(mission.squads),
        }
      }
      sessionID = receipt.session
      agentID = receipt.agent
      modelFamily = receipt.family
      previous = receipt.end
      if (!workspace) {
        if (!receipt.workspace) throw new RsiDomainError("workspace_unreproducible")
        const captured: FrozenWorkspace = JSON.parse(receipt.workspace)
        workspace = { ...captured, sourceOccurrenceID: id }
        if (request.includeInitialSessionMemory) {
          if (
            spec.kind !== "workspace" ||
            receipt.kind !== "session" ||
            !request.authorized ||
            key !== "project:" + workspace.projectID
          ) throw new RsiDomainError("invalid_request")
          initialSessionMemory = initialMemoryRef(db, receipt, workspace.projectID)
        }
      }
      const parts = db.all<{ id: string; data: string }>(
        sql`SELECT id,data FROM part WHERE message_id=${receipt.input}
            ORDER BY time_created,id`,
      ).flatMap(({ id, data }) => {
        const part = JSON.parse(data)
        return isUserTextPart(part) ? [{ id, text: part.text }] : []
      })
      const turn: CapsuleRevision["turns"][number] = { text: parts.map((p) => p.text).join("\n") }
      if (spec.kind === "multi_turn_rubric" && receipt.terminal) {
        const final = db.get<{ id: string }>(sql`SELECT p.id FROM part p JOIN message m ON m.id=p.message_id
          WHERE m.session_id=${receipt.session} AND m.id=${receipt.terminal} AND json_extract(m.data,'$.role')='assistant'
            AND json_extract(p.data,'$.type')='text' AND coalesce(json_extract(p.data,'$.synthetic'),0)=0
          ORDER BY p.time_created DESC,p.id DESC LIMIT 1`)
        if (final && spec.requiredEvidence.includes(final.id)) {
          turn.requiredReplyRef = final.id
          sourceEvidenceRefs.push(final.id)
        }
      }
      turns.push(turn)
      sourceEvidenceRefs.push(...parts.map((p) => p.id))
      if (
        spec.kind === "workspace" &&
        !spec.proof &&
        db.get(sql`SELECT 1 FROM rsi_friction_event e WHERE e.occurrence_id=${id} AND e.kind='verified_error_recovery'
     AND json_extract(e.evidence,'$.parts[0]')=${spec.failureRef} AND json_extract(e.evidence,'$.parts[#-1]')=${spec.successRef}
     AND EXISTS (SELECT 1 FROM json_each(e.evidence,'$.files') f JOIN json_each(${JSON.stringify(spec.expectedArtifactRefs)}) a
       ON f.value=json_extract(a.value,'$.path'))`)
      ) {
        checkedRecovery = true
        sourceEvidenceRefs.push(spec.failureRef, spec.successRef)
      }
    }
    if (!workspace || !agentID || !modelFamily || !request.authorized) throw new RsiDomainError("invalid_request")
    if (
      spec.kind === "multi_turn_rubric" &&
      (turns.length < 2 ||
        !spec.requiredEvidence.every((ref) => turns.some((t) => t.requiredReplyRef === ref)) ||
        new Set(spec.requiredEvidence).size !== spec.requiredEvidence.length ||
        new Set(spec.dimensions).size !== spec.dimensions.length)
    )
      throw new RsiDomainError("invalid_oracle")
    if (spec.kind === "workspace") {
      if (spec.proof === "snapshot_transition") {
        if (
          !transition ||
          transition.before !== workspace.snapshotTreeOID ||
          transition.after.projectID !== workspace.projectID ||
          transition.failure.pass ||
          !transition.success.pass
        )
          throw new RsiDomainError("invalid_oracle")
        sourceEvidenceRefs.push(spec.failureRef, spec.successRef)
      } else if (!checkedRecovery) throw new RsiDomainError("invalid_oracle")
    }
    return draft(db, {
      scopeKey: key,
      workspace,
      agentID,
      modelFamily,
      turns,
      execution,
      transition,
      long: !!execution,
      sourceEvidenceRefs,
      initialSessionMemory,
      sourceOccurrenceIDs: request.sourceOccurrenceIDs,
      familyID: request.familyID,
      domain: request.domain,
      bucket: request.bucket,
      verifier: request.verifier,
    })
  }
  export function draft(db: Database.TxOrDb, input: Omit<CapsuleRevision, "id" | "state" | "expiresAt" | "revision">) {
    validate(input.verifier)
    if (
      !input.turns.length ||
      input.turns.some((t) => !t.text.trim()) ||
      !input.sourceOccurrenceIDs.length ||
      !input.sourceEvidenceRefs.length ||
      !input.sourceOccurrenceIDs.includes(input.workspace.sourceOccurrenceID)
    )
      throw new RsiDomainError("invalid_request")
    for (const source of input.sourceOccurrenceIDs) {
      if (
        db.get(
          sql`SELECT 1 FROM rsi_capsule_revision r,json_each(r.spec_ref,'$.sourceOccurrenceIDs') j WHERE j.value=${source} AND family_id!=${input.familyID}`,
        )
      )
        throw new RsiDomainError("holdout_family_exposed")
    }
    // Same registered oracle or same normalized task with substituted numbers
    // must stay within one family, independent of the input writing system.
    const normalized = (turns: CapsuleRevision["turns"]) =>
      JSON.stringify(
        turns.map(({ text }) =>
          text
            .normalize("NFKC")
            .toLowerCase()
            .replace(/\p{N}+/gu, "#")
            .replace(/[\p{P}\p{Z}\s]+/gu, " ")
            .trim(),
        ),
      )
    const intent = normalized(input.turns)
    const target = JSON.stringify(VerifierRegistry.goalKey(input.verifier, { projectID: input.workspace.projectID }))
    for (const previous of db.all<{ spec_ref: string; verifier_ref: string; bucket: string; family_id: string }>(
      sql`SELECT r.spec_ref,r.verifier_ref,f.bucket,r.family_id FROM rsi_capsule_revision r JOIN rsi_family f ON r.family_id=f.id WHERE r.family_id!=${input.familyID} AND json_type(r.spec_ref,'$.turns')='array'`,
    )) {
      const old = JSON.parse(previous.spec_ref)
      const oldTarget = JSON.stringify(
        VerifierRegistry.goalKey(JSON.parse(previous.verifier_ref), { projectID: String(old.workspace?.projectID ?? "") }),
      )
      if (normalized(old.turns) === intent || oldTarget === target)
        throw new RsiDomainError("holdout_family_exposed")
      if (
        input.scopeKey === "global" &&
        old.workspace.projectID === input.workspace.projectID &&
        previous.bucket !== input.bucket
      )
        throw new RsiDomainError("holdout_family_exposed")
    }
    assign(db, input.familyID, input.bucket)
    const prior = db.get<{ state: string }>(sql`SELECT state FROM rsi_capsule_revision
      WHERE family_id=${input.familyID} AND scope_key=${input.scopeKey} ORDER BY rev DESC LIMIT 1`)
    const state = prior?.state === "quarantined" ? "quarantined" : "draft"
    const { verifier, ...spec } = input
    const id = crypto.randomUUID(),
      expires = Date.now() + (input.bucket === "hot" ? 30 : 90) * 86400000
    db.run(
      sql`INSERT INTO rsi_capsule_revision SELECT ${id},${input.scopeKey},${input.familyID},coalesce(max(rev),0)+1,${JSON.stringify({ ...spec, evidenceProjection })},${JSON.stringify(verifier)},${state},${expires} FROM rsi_capsule_revision WHERE family_id=${input.familyID} AND scope_key=${input.scopeKey}`,
    )
    return id
  }
  export function read(db: Database.TxOrDb, id: string): CapsuleRevision {
    const r = db.get<{
      spec_ref: string
      verifier_ref: string
      rev: number
      state: string
      expires_ms: number
      bucket: string
    }>(sql`SELECT r.*,f.bucket FROM rsi_capsule_revision r JOIN rsi_family f ON f.id=r.family_id WHERE r.id=${id} AND ${currentEvidence}`)
    if (!r || JSON.parse(r.spec_ref).archive) throw new RsiDomainError("workspace_unreproducible")
    return {
      ...JSON.parse(r.spec_ref),
      id,
      revision: r.rev,
      state: r.state,
      bucket: r.bucket,
      expiresAt: r.expires_ms,
      verifier: JSON.parse(r.verifier_ref),
    }
  }
  export function calibrate(db: Database.TxOrDb, id: string) {
    const capsule = read(db, id)
    // EvaluationPlan has checked every final attempt in both arms. Never
    // splice recent runs from different plans into a calibration.
    const latest = db.get<{
      state: string
    }>(sql`SELECT p.state FROM rsi_evaluation_plan p JOIN rsi_plan_member m ON m.plan_id=p.id
       WHERE m.revision_id=${id} AND p.purpose='qualification' ORDER BY p.rowid DESC LIMIT 1`)
    if (capsule.state === "retired" || capsule.expiresAt <= Date.now() || latest?.state !== "passed")
      throw new RsiDomainError("evaluation_incomplete")
    // Concurrent qualifications and recovered plans can finish out of revision order.
    const live = db.get<{ id: string; rev: number }>(
      sql`SELECT id,rev FROM rsi_capsule_revision WHERE scope_key=${capsule.scopeKey}
          AND family_id=${capsule.familyID} AND state='eligible'`,
    )
    if (live && live.rev > capsule.revision) {
      retire(db, id)
      return "superseded"
    }
    if (live?.id !== id) {
      if (live) retire(db, live.id)
      db.run(sql`UPDATE rsi_capsule_revision SET state='eligible' WHERE id=${id}`)
    }
    return "eligible"
  }
  export function retire(db: Database.TxOrDb, id: string) {
    db.run(sql`UPDATE rsi_capsule_revision SET state='retired' WHERE id=${id}`)
  }
  export function quarantine(db: Database.TxOrDb, id: string) {
    db.run(
      sql`UPDATE rsi_capsule_revision SET state='quarantined',expires_ms=${Date.now() + 30 * 86400000} WHERE id=${id} AND state IN ('draft','eligible')`,
    )
  }
  export function eligible(db: Database.TxOrDb, key: string, modelFamily: string, runtimeProfile?: string) {
    const now = Date.now()
    db.run(sql`UPDATE rsi_capsule_revision SET state='retired' WHERE state='quarantined' AND expires_ms<=${now}`)
    const runtimeFilter = runtimeProfile
      ? sql` AND json_extract(r.spec_ref,'$.workspace.runtimeProfileID')=${runtimeProfile}`
      : sql.empty()
    return db
      .all<{
        id: string
      }>(
        sql`SELECT r.id FROM rsi_capsule_revision r JOIN rsi_family f ON r.family_id=f.id WHERE r.scope_key=${key} AND ${currentEvidence} AND r.state='eligible' AND r.expires_ms>${now} AND f.bucket!='meta_holdout' AND json_extract(r.spec_ref,'$.modelFamily')=${modelFamily}${runtimeFilter} ORDER BY r.family_id`,
      )
      .map((row) => read(db, row.id))
  }
  export function summary(input: { scope: RsiScope; projectID?: string | null; runtimeProfile?: string }) {
    const key = rsiScopeKey(input.scope, input.projectID)
    const runtimeFilter = input.runtimeProfile
      ? sql` AND json_extract(r.spec_ref,'$.workspace.runtimeProfileID')=${input.runtimeProfile}`
      : sql.empty()
    const counts = Database.use(
      (db) =>
        db.get<{ hot: number; anchorHoldout: number; oodHoldout: number; total: number }>(
          sql`SELECT count(*) FILTER(WHERE bucket='hot') hot,count(*) FILTER(WHERE bucket='anchor_holdout') anchorHoldout,count(*) FILTER(WHERE bucket='ood_holdout') oodHoldout,count(*) total FROM rsi_capsule_revision r JOIN rsi_family f ON f.id=r.family_id WHERE scope_key=${key} AND ${currentEvidence} AND state='eligible' AND expires_ms>${Date.now()} AND bucket!='meta_holdout'${runtimeFilter}`,
        )!,
    )
    const { assistedPerGroup, automaticDevelopment, automaticHoldout } = releaseRequirements
    return { ...counts, assistedPerGroup, automaticDevelopment, automaticHoldout }
  }
}

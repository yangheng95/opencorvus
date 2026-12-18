import { enqueueLearning } from "./occurrence"
import { Database, sql } from "@/storage/db"
import type { FrozenWorkspace } from "@/snapshot/materialize"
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
  workspace: FrozenWorkspace
  modelFamily: string
  agentID: string
  turns: { text: string }[]
  verifier: VerifierSpec
  long?: boolean
  state: "draft" | "eligible" | "quarantined" | "retired"
  expiresAt: number
}

export namespace EvalBank {
  export function assign(db: Database.TxOrDb, id: string, bucket: RsiEvalBucket) {
    db.run(sql`INSERT INTO rsi_family(id,bucket) VALUES(${id},${bucket}) ON CONFLICT DO NOTHING`)
    const family = db.get<{ bucket: RsiEvalBucket }>(sql`SELECT bucket FROM rsi_family WHERE id=${id}`)!
    if (family.bucket !== bucket) throw new RsiDomainError("holdout_family_exposed")
    return family
  }
  export function validate(spec: VerifierSpec) {
    const valid =
      spec.kind === "workspace"
        ? spec.checkerID &&
          spec.checkerRevision &&
          spec.expectedArtifactRefs.length &&
          spec.failureRef &&
          spec.successRef &&
          spec.failureRef !== spec.successRef
        : spec.kind === "multi_turn_rubric"
          ? spec.rubricID &&
            spec.requiredEvidence.length &&
            spec.dimensions.length &&
            spec.minScore > 0 &&
            spec.minScore <= 1
          : spec.kind === "micro_tool" &&
            spec.toolID &&
            spec.cases.filter((c) => c.category === "normal").length >= 2 &&
            ["boundary", "domain_error", "holdout"].every((k) => spec.cases.some((c) => c.category === k)) &&
            spec.cases.every((c) => c.expectedOutput !== undefined)
    if (!valid) throw new RsiDomainError("invalid_oracle")
  }
  export function fromOccurrence(db: Database.TxOrDb, key: string, request: z.infer<typeof RsiQualificationSchema>) {
    const turns: { text: string }[] = []
    const sourceEvidenceRefs: string[] = []
    let workspace: FrozenWorkspace | undefined,
      agentID: string | undefined,
      modelFamily: string | undefined,
      sessionID: string | undefined
    let previous = 0
    for (const id of request.sourceOccurrenceIDs) {
      const receipt = db.get<{
        session: string
        input: string
        agent: string
        family: string
        start: number
        end: number
        workspace: string | null
      }>(sql`
    SELECT s.id session,u.id input,json_extract(u.data,'$.agent') agent,json_extract(p.payload,'$.model_family') family,
      json_extract(o.result,'$.from_seq') start,json_extract(o.result,'$.through_seq') end,
      (SELECT json_extract(w.payload,'$.workspace') FROM session_event w WHERE w.session_id=s.id AND w.kind='session_control' AND w.ref_id=u.id
        AND json_extract(w.payload,'$.control_kind')='rsi_workspace' AND w.seq BETWEEN json_extract(o.result,'$.from_seq') AND json_extract(o.result,'$.through_seq') ORDER BY w.seq LIMIT 1) workspace
    FROM rsi_operation o JOIN session s ON s.id=json_extract(o.request,'$.sessionID')
    JOIN session_event user_event ON user_event.session_id=s.id AND user_event.kind='user_input'
      AND user_event.seq BETWEEN json_extract(o.result,'$.from_seq') AND json_extract(o.result,'$.through_seq')
      AND (json_extract(o.request,'$.kind') IN ('task','mission') OR user_event.ref_id=json_extract(o.request,'$.userMessageID'))
    JOIN message u ON u.session_id=s.id AND u.id=user_event.ref_id
    JOIN session_event p ON p.session_id=s.id AND p.kind='session_control' AND json_extract(p.payload,'$.control_kind')='genome_pin'
    WHERE o.idem=${id} AND o.kind='observe' AND (${key}='global' OR o.scope_key=${key}) AND o.scope_key='project:'||s.project_id AND s.project_id=json_extract(o.request,'$.projectID')
     AND json_extract(u.data,'$.author')='user' AND json_extract(s.metadata,'$.rsiRunID') IS NULL ORDER BY user_event.seq LIMIT 1`)
      if (
        !receipt ||
        receipt.start <= previous ||
        (sessionID && sessionID !== receipt.session) ||
        (modelFamily && modelFamily !== receipt.family) ||
        (agentID && agentID !== receipt.agent)
      )
        throw new RsiDomainError("invalid_request")
      sessionID = receipt.session
      agentID = receipt.agent
      modelFamily = receipt.family
      previous = receipt.end
      if (!workspace) {
        if (!receipt.workspace) throw new RsiDomainError("workspace_unreproducible")
        workspace = { ...JSON.parse(receipt.workspace), sourceOccurrenceID: id }
      }
      const parts = db.all<{ id: string; text: string }>(
        sql`SELECT id,json_extract(data,'$.text') text FROM part WHERE message_id=${receipt.input} AND json_extract(data,'$.type')='text' AND coalesce(json_extract(data,'$.synthetic'),0)=0 ORDER BY time_created,id`,
      )
      turns.push({ text: parts.map((p) => p.text).join("\n") })
      sourceEvidenceRefs.push(...parts.map((p) => p.id))
      const spec = request.verifier
      if (
        spec.kind === "workspace" &&
        db.get(sql`SELECT 1 FROM rsi_friction_event e WHERE e.occurrence_id=${id} AND e.kind='verified_error_recovery'
     AND json_extract(e.evidence,'$.parts[0]')=${spec.failureRef} AND json_extract(e.evidence,'$.parts[#-1]')=${spec.successRef}`)
      )
        sourceEvidenceRefs.push(spec.failureRef, spec.successRef)
    }
    if (!workspace || !agentID || !modelFamily || !request.authorized) throw new RsiDomainError("invalid_request")
    if (request.verifier.kind === "workspace" && !sourceEvidenceRefs.includes(request.verifier.successRef))
      throw new RsiDomainError("invalid_oracle")
    return draft(db, {
      scopeKey: key,
      workspace,
      agentID,
      modelFamily,
      turns,
      sourceEvidenceRefs,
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
    const normalized = (turns: { text: string }[]) =>
      new Set(
        turns
          .flatMap((t) =>
            t.text
              .normalize("NFKC")
              .toLowerCase()
              .split(/[^\p{L}\p{N}]+/u),
          )
          .filter(Boolean),
      )
    const terms = normalized(input.turns)
    for (const previous of db.all<{ spec_ref: string; bucket: string; family_id: string }>(
      sql`SELECT r.spec_ref,f.bucket,r.family_id FROM rsi_capsule_revision r JOIN rsi_family f ON r.family_id=f.id WHERE r.family_id!=${input.familyID} AND json_type(r.spec_ref,'$.turns')='array'`,
    )) {
      const old = JSON.parse(previous.spec_ref)
      const other = normalized(old.turns)
      const common = [...terms].filter((w) => other.has(w)).length
      if (common > 0 && common / (terms.size + other.size - common) > 0.85)
        throw new RsiDomainError("holdout_family_exposed")
      if (
        input.scopeKey === "global" &&
        old.workspace.projectID === input.workspace.projectID &&
        previous.bucket !== input.bucket
      )
        throw new RsiDomainError("holdout_family_exposed")
    }
    assign(db, input.familyID, input.bucket)
    const { verifier, ...spec } = input
    const id = crypto.randomUUID(),
      expires = Date.now() + (input.bucket === "hot" ? 30 : 90) * 86400000
    db.run(
      sql`INSERT INTO rsi_capsule_revision SELECT ${id},${input.scopeKey},${input.familyID},coalesce(max(rev),0)+1,${JSON.stringify(spec)},${JSON.stringify(verifier)},'draft',${expires} FROM rsi_capsule_revision WHERE family_id=${input.familyID} AND scope_key=${input.scopeKey}`,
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
    }>(sql`SELECT r.*,f.bucket FROM rsi_capsule_revision r JOIN rsi_family f ON f.id=r.family_id WHERE r.id=${id}`)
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
    const required = capsule.state === "quarantined" ? 5 : 3
    const samples = db.all<{
      state: string
    }>(sql`SELECT r.state FROM rsi_capsule_run r JOIN rsi_plan_member m USING(plan_id,pair_id) JOIN rsi_evaluation_plan p ON p.id=m.plan_id
   WHERE m.revision_id=${id} AND r.arm='base' AND p.purpose='qualification' AND r.ended_ms IS NOT NULL ORDER BY r.ended_ms DESC,r.rowid DESC LIMIT ${required}`)
    if (
      capsule.state === "retired" ||
      capsule.expiresAt <= Date.now() ||
      samples.length < required ||
      !samples.every((r) => r.state === "pass")
    )
      throw new RsiDomainError("evaluation_incomplete")
    db.run(
      sql`UPDATE rsi_capsule_revision SET state='retired' WHERE family_id=${capsule.familyID} AND scope_key=${capsule.scopeKey} AND state='eligible'`,
    )
    db.run(sql`UPDATE rsi_capsule_revision SET state='eligible' WHERE id=${id}`)
    if (capsule.bucket === "hot") for (const source of capsule.sourceOccurrenceIDs) enqueueLearning(db, source)
  }
  export function retire(db: Database.TxOrDb, id: string) {
    db.run(sql`UPDATE rsi_capsule_revision SET state='retired' WHERE id=${id}`)
  }
  export function quarantine(db: Database.TxOrDb, id: string) {
    db.run(
      sql`UPDATE rsi_capsule_revision SET state='quarantined',expires_ms=${Date.now() + 30 * 86400000} WHERE id=${id} AND state='eligible'`,
    )
  }
  export function eligible(db: Database.TxOrDb, key: string, modelFamily: string) {
    const now = Date.now()
    db.run(sql`UPDATE rsi_capsule_revision SET state='retired' WHERE state='quarantined' AND expires_ms<=${now}`)
    return db
      .all<{
        id: string
      }>(
        sql`SELECT r.id FROM rsi_capsule_revision r JOIN rsi_family f ON r.family_id=f.id WHERE r.scope_key=${key} AND r.state='eligible' AND r.expires_ms>${now} AND f.bucket!='meta_holdout' AND json_extract(r.spec_ref,'$.modelFamily')=${modelFamily} ORDER BY r.family_id`,
      )
      .map((row) => read(db, row.id))
  }
  export function summary(input: { scope: RsiScope; projectID?: string | null }) {
    const key = rsiScopeKey(input.scope, input.projectID)
    return Database.use(
      (db) =>
        db.get<{ hot: number; anchorHoldout: number; oodHoldout: number; total: number }>(
          sql`SELECT count(*) FILTER(WHERE bucket='hot') hot,count(*) FILTER(WHERE bucket='anchor_holdout') anchorHoldout,count(*) FILTER(WHERE bucket='ood_holdout') oodHoldout,count(*) total FROM rsi_capsule_revision r JOIN rsi_family f ON f.id=r.family_id WHERE scope_key=${key} AND state='eligible' AND expires_ms>${Date.now()} AND bucket!='meta_holdout'`,
        )!,
    )
  }
}

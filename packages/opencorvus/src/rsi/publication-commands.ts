import { canonicalWireSha256 } from "@/util/canonical-digest"
import {
  RsiDomainError, RsiAssetKindSchema, RsiAssetEditRequestSchema, normalizeModelFamily,
  type DeploymentRef, type ScopeRef, type RsiPolicyUpdateRequest, type RsiEvolveRequest,
  type RsiBudgetResolveRequest, type RsiTier, type RsiMutation, type RsiAssetKind,
  type RsiOperation, type RsiCurationBrief,
} from "./types"

type ModelIdentity = {
  modelProviderID: string; modelID: string; apiModelID: string; modelFamily: string
  priceRevision: string; configRevision: string
}
export function sameModelIdentity(a: ModelIdentity, b: ModelIdentity) {
  return a.modelProviderID === b.modelProviderID && a.modelFamily === b.modelFamily &&
    a.modelID === b.modelID && a.apiModelID === b.apiModelID &&
    a.priceRevision === b.priceRevision && a.configRevision === b.configRevision
}

type Command = RsiMutation & Record<string, unknown>
type ObservationWindow = { sinceMs: number; throughMs: number; operationID?: string }
type Edit = { path: string; content: string | null }
type Activation = { id: string; commit_sha: string; recovery_id: string | null }
type Resolution = { scopeKey: string; callID: string; reason: string; actor: string }
type NewOperation = {
  id: string; scope_key: string; correlation_id: string; idem: string; kind: string; request: Record<string, unknown>
  state: string; phase: string; due_ms: number; created_ms: number; updated_ms: number
}
export interface Evidence<Benefit = unknown> {
  skillBenefit?: Benefit
  operationID: string
  candidateTreeOID: string
  baseline: string
  critic: string
  review?: { reason?: string; notes?: string }
  reports: {
    total: number
    passed: number
    plannedTotal: number
    infraErrorCount: number
    aborted: boolean
    rate: number | null
  }[]
}

export function createPublicationCommands<
  Db, Operation extends NewOperation & {
    basis: Record<string, unknown> | null; result: Record<string, unknown> | null; commit_sha: string | null
  },
  OperationContext extends {
    op: Operation; scopeKey: string; operationID: string; correlationID: string; signal: AbortSignal
  },
  GenerationBasis extends ModelIdentity & {
    deploymentBase: DeploymentRef; globalBase: DeploymentRef; factoryRevision: string
    operatorPolicyRevision: number; candidateTreeOID: string; effectiveModules: readonly RsiAssetKind[]
  },
  Limits extends { allowedModules: RsiAssetKind[] }, Requirements, Families, Proposal,
>({
  Database, Store, Ledger, RsiConversation, assertDeployment, activation, activate, pointer, updatePolicy,
  publish, warmDeployedProjectTrees, tree, gitTreeOID, Repo, GenomeTreeCache, RsiEvaluator, metaQualified,
  manualAssetEdits, revision, revertEdits, RsiEvolutionEngine, SkillCrystallizer, resolveModel,
  markCurating, insertChild, curate,
}: {
  Database: { use<T>(fn: (db: Db) => T, ...sync: T extends PromiseLike<unknown> ? [never] : []): T; immediateTransaction(fn: (db: Db) => void): void; effect(fn: () => void): void }
  Store: {
    row(db: Db, id: string): Operation
    cancel(db: Db, id: string, key: string): void
    supersede(db: Db, key: string, cause: "revision"): void
    finish(db: Db, op: Operation, state: RsiOperation["state"], reason: string, options?: {
      details?: Record<string, unknown>; event?: string; audit?: { title: string; summary: string; modules?: RsiAssetKind[] }
    }): void
  }
  Ledger: {
    assertRunning(db: Db, ctx: OperationContext): void
    totals(db: Db, input: { operationID: string }): { open: number }
    resolveUncertain(db: Db, input: Resolution & { resolvedMicro?: number }): { operationID: string; blockingRemaining: number }
    acknowledgeOverrun(db: Db, input: Resolution): { operationID: string }
  }
  RsiConversation: {
    invalidateDeploymentInTransaction(db: Db, id: string): void
    notifyStateInTransaction(db: Db, id: string): void
  }
  assertDeployment(db: Db, ref: DeploymentRef): void
  activation(db: Db, key: string, id: string): Activation
  activate(db: Db, ctx: OperationContext, scope: ScopeRef, sha: string, ref: DeploymentRef, recovery?: string | null): void
  pointer(db: Db, key: string): { repo_path: string; policy: { revision: number } }
  updatePolicy(db: Db, req: RsiPolicyUpdateRequest): { before: { revision: number }; after: { revision: number } }
  publish(ctx: OperationContext, effect: "change" | "noop", fn: (db: Db, req: Command) => void): Promise<void>
  warmDeployedProjectTrees(): void
  tree(scope: ScopeRef, sha: string): ReadonlyMap<string, string>
  gitTreeOID(repo: string, sha: string): string
  Repo: { healthStats(db: Db, id: string): { failures: number; verified: number } }
  GenomeTreeCache: { factoryRevision(): string }
  RsiEvaluator: { qualifiedFamilies(db: Db, id: string, plan: string, basis: GenerationBasis): Families }
  metaQualified(db: Db, basis: GenerationBasis): boolean
  manualAssetEdits(req: ReturnType<typeof RsiAssetEditRequestSchema.parse>): Edit[]
  revision(value: unknown): string
  revertEdits(db: Db, scope: ScopeRef, expected: DeploymentRef, id: string): Edit[]
  RsiEvolutionEngine: { propose(req: RsiEvolveRequest, signal: AbortSignal, family: string, window?: ObservationWindow): Promise<Proposal | null> }
  SkillCrystallizer: { listSkills(input: { projectID: string }): readonly { scopeKey: string; skillName: string; lifecycle: string }[] }
  resolveModel(scope: ScopeRef): Promise<{ config: unknown; model?: {
    providerID: string; id: string; api: { id: string }; family?: string
  }; priceRevision: string }>
  markCurating(db: Db, operationID: string): void
  insertChild(db: Db, row: NewOperation): Operation
  curate(input: ScopeRef & {
    correlationID: string; requirements: Requirements; note?: string; window?: ObservationWindow; now: number
    operationID: string; activeActivationID: string; maxTier: RsiTier; limits: Limits; abort: AbortSignal
  }): Promise<
    | { action: "noop"; reasonCode: string; summary: string; digest: unknown }
    | { action: "request_evolution"; mode: string; maxTier: RsiTier; targetModules?: RsiAssetKind[]; curation: RsiCurationBrief; digest: unknown }
  >
}) {
  async function proposalFor(
    ctx: OperationContext,
    scope: ScopeRef,
    req: Command,
    modelFamily: string,
  ) {
    const base = req.expected.commitSha
    const manual = {
      kind: "propose",
      origin: "manual",
      searchParent: base,
      edits: [] as Edit[],
      targetModules: RsiAssetKindSchema.options,
      evidenceRefs: [] as string[],
      maxTier: 4,
      title: String(req.title ?? ctx.op.kind),
      hypothesis: String(req.hypothesis ?? req.reason ?? req.title ?? ctx.op.kind),
    } as const
    switch (ctx.op.kind) {
      case "edit":
        return {
          ...manual,
          edits: manualAssetEdits(RsiAssetEditRequestSchema.parse(req)),
        }
      case "evolve":
        return RsiEvolutionEngine.propose(
          { ...req, sessionID: req.sessionID ?? ctx.op.result?.sessionID } as RsiEvolveRequest,
          ctx.signal,
          modelFamily,
          ctx.op.result?.window
            ? { ...(ctx.op.result.window as ObservationWindow), operationID: ctx.operationID }
            : undefined,
        )
      case "revert": {
        const id = String(req.revertedActivationID)
        const edits = Database.use((db) => revertEdits(db, scope, req.expected, id))
        return { ...manual, edits, evidenceRefs: [id], exactPolicy: true }
      }
      case "skill": {
        const promote = req.action === "promote_global"
        const source = promote ? (req.source as DeploymentRef) : req.expected
        if (!source || (promote && (scope.scope !== "global" || !source.scopeKey.startsWith("project:"))))
          throw new RsiDomainError("invalid_request")
        Database.use((db) => assertDeployment(db, source))
        const sourceTree = tree(
          promote ? { scope: "project", projectID: source.scopeKey.slice(8) } : scope,
          source.commitSha,
        )
        if (promote) {
          const skill = SkillCrystallizer.listSkills({ projectID: source.scopeKey.slice(8) }).find(
            (s) => s.scopeKey === source.scopeKey && s.skillName === req.skillName,
          )
          if (skill?.lifecycle !== "candidate_global") throw new RsiDomainError("skill_promotion_evidence_required")
        }
        const files = [...sourceTree].filter(([key]) => key.startsWith("skills/" + req.skillName + "/"))
        if (!files.length) throw new RsiDomainError("generation_not_found")
        return {
          ...manual,
          title: req.action + " " + req.skillName,
          targetModules: ["skill"] as const,
          evidenceRefs: [source.activationID, revision(files)],
          edits: [
            ...files.map(([path, body]) => ({ path, content: req.action === "archive" ? null : body })),
            ...(promote
              ? [...tree(scope, base).keys()]
                  .filter((key) => key.startsWith("skills/" + req.skillName + "/") && !sourceTree.has(key))
                  .map((path) => ({ path, content: null }))
              : []),
          ],
        }
      }
      default:
        throw new RsiDomainError("invalid_request")
    }
  }
  async function modelContext(scope: ScopeRef) {
    const { config, model, priceRevision } = await resolveModel(scope)
    const configRevision = canonicalWireSha256("rsi-config", config)
    if (!model)
      return {
        modelProviderID: "",
        priceRevision: "",
        modelID: "",
        apiModelID: "",
        modelFamily: "general",
        configRevision,
      }
    return {
      modelProviderID: model.providerID,
      priceRevision,
      modelID: model.id,
      apiModelID: model.api.id,
      modelFamily: normalizeModelFamily(model.family),
      configRevision,
    }
  }
  function eligibleFamilies(db: Db, id: string, basis: GenerationBasis) {
    const op = Store.row(db, id)
    const evidence = op.result?.evaluation as Evidence | undefined
    if (
      !evidence ||
      evidence.operationID !== id ||
      evidence.candidateTreeOID !== basis.candidateTreeOID ||
      evidence.baseline !== basis.deploymentBase.activationID ||
      evidence.critic !== "approved"
    )
      return
    if (
      basis.effectiveModules.includes("meta") &&
      ((op.result?.meta as { state?: string })?.state !== "passed" || !metaQualified(db, basis))
    )
      return
    if (typeof op.result?.replayPlanID === "string")
      return RsiEvaluator.qualifiedFamilies(db, id, op.result.replayPlanID, basis)
  }
  function checkBasis(db: Db, basis: GenerationBasis) {
    assertDeployment(db, basis.deploymentBase)
    assertDeployment(db, basis.globalBase)
    if (
      basis.factoryRevision !== GenomeTreeCache.factoryRevision() ||
      basis.operatorPolicyRevision !== pointer(db, basis.deploymentBase.scopeKey).policy.revision
    )
      throw new RsiDomainError("genome_conflict")
  }

  function command(ctx: OperationContext, scope: ScopeRef, req: Command) {
    const { op, scopeKey } = ctx
    if (op.kind === "skill" && req.action === "activate") {
      return publish(ctx, "noop", (db, { expected }) => {
        if (!tree(scope, expected.commitSha).has(`skills/${req.skillName}/SKILL.md`))
          throw new RsiDomainError("generation_not_found")
        Store.finish(db, op, "noop", "no_changes")
      })
    }
    if (["cancel", "policy", "rollback", "circuit_break", "approve", "budget_resolve"].includes(op.kind))
      return change(ctx, scope, req)
  }

  async function change(ctx: OperationContext, scope: ScopeRef, req: Command) {
    const { op, scopeKey } = ctx
    const approvalModel = op.kind === "approve" ? await modelContext(scope) : undefined
    if (scope.scope === "global" && ["approve", "rollback", "circuit_break"].includes(op.kind))
      warmDeployedProjectTrees()
    return publish(ctx, "change", (db, { expected }) => {
      if (op.kind === "cancel") {
        Store.cancel(db, String(req.operationID), scopeKey)
        Store.finish(db, op, "done", "cancel_requested", { details: { operationID: req.operationID } })
        return
      }
      if (op.kind === "budget_resolve") {
        const resolveReq = req as RsiBudgetResolveRequest
        const details =
          resolveReq.action === "settle_uncertain"
            ? Ledger.resolveUncertain(db, {
                scopeKey,
                callID: resolveReq.callID,
                resolvedMicro: resolveReq.resolvedMicroUsd,
                reason: resolveReq.reason,
                actor: "user",
              })
            : Ledger.acknowledgeOverrun(db, {
                scopeKey,
                callID: resolveReq.callID,
                reason: resolveReq.reason,
                actor: "user",
              })
        if (
          resolveReq.action === "settle_uncertain" &&
          "blockingRemaining" in details &&
          details.blockingRemaining === 0
        ) {
          const targetOp = Store.row(db, details.operationID)
          if (targetOp.state === "reconciling") {
            Store.finish(
              db,
              targetOp,
              targetOp.phase === "cancelled" ? "cancelled" : "failed",
              String(targetOp.result?.reasonCode ?? "budget_resolved"),
            )
          }
        }
        Store.finish(db, op, "done", resolveReq.action, { details })
        return
      }
      if (op.kind === "policy") {
        const details = updatePolicy(db, req as RsiPolicyUpdateRequest)
        const changed = details.after.revision !== details.before.revision
        if (changed) {
          Store.supersede(db, scopeKey, "revision")
          RsiConversation.invalidateDeploymentInTransaction(db, expected.activationID)
          RsiConversation.notifyStateInTransaction(db, Store.row(db, expected.activationID).correlation_id)
        }
        Store.finish(db, op, "done", changed ? "policy_updated" : "noop", { details })
        return
      }
      if (op.kind === "approve") {
        const staged = Store.row(db, String(req.stagedOperationID))
        if (staged.state !== "staged") throw new RsiDomainError("staged_superseded")
        const basis = staged.basis as unknown as GenerationBasis
        if (
          !basis ||
          staged.scope_key !== scopeKey ||
          staged.commit_sha !== req.candidateCommit ||
          !eligibleFamilies(db, staged.id, basis)
        )
          throw new RsiDomainError("generation_not_promotable")
        if (!approvalModel || !sameModelIdentity(basis, approvalModel)) {
          Store.finish(db, staged, "superseded", "staged_superseded", { event: "supersede" })
          Store.finish(db, op, "conflict", "staged_superseded")
          return
        }
        if (Ledger.totals(db, { operationID: staged.id }).open) throw new RsiDomainError("budget_ledger_inconsistent")
        if (staged.request.source) assertDeployment(db, staged.request.source as DeploymentRef)
        checkBasis(db, basis)
        if (gitTreeOID(pointer(db, scopeKey).repo_path, staged.commit_sha!) !== basis.candidateTreeOID)
          throw new RsiDomainError("genome_corrupt")
        Store.finish(db, staged, "promoted", "approved", { details: { activationID: op.id } })
        activate(db, ctx, scope, staged.commit_sha!, expected)
        return
      }
      const active = activation(db, scopeKey, expected.activationID)
      if (op.kind === "circuit_break" && req.failedActivationID !== active.id)
        throw new RsiDomainError("generation_not_head")
      const target =
        op.kind === "circuit_break" || req.targetActivationID === "last_known_good"
          ? active.recovery_id
          : req.targetActivationID
      let dest = !target || target === "factory" ? null : activation(db, scopeKey, String(target))
      if (op.kind === "circuit_break" || req.targetActivationID === "last_known_good") {
        const seen = new Set([active.id])
        while (dest && dest.commit_sha !== "factory") {
          if (seen.has(dest.id)) throw new RsiDomainError("genome_corrupt")
          seen.add(dest.id)
          const stats = Repo.healthStats(db, dest.id)
          const imported = Store.row(db, dest.id).kind === "import"
          if (dest.commit_sha !== active.commit_sha && !stats.failures && (stats.verified || imported)) break
          dest = dest.recovery_id ? activation(db, scopeKey, dest.recovery_id) : null
        }
      }
      activate(db, ctx, scope, dest?.commit_sha ?? "factory", expected, dest?.recovery_id ?? null)
    })
  }

  async function runCurator(
    ctx: OperationContext, scope: ScopeRef, req: Command, limits: Limits, requirements: Requirements,
    options?: { wake?: (op: Operation) => void },
  ) {
    const { op, scopeKey, operationID, correlationID } = ctx
    const requested = (req as RsiEvolveRequest).targetModules
    if (requested) limits.allowedModules = limits.allowedModules.filter((kind) => requested.includes(kind))
    Database.immediateTransaction((db) => {
      Ledger.assertRunning(db, ctx)
      markCurating(db, operationID)
      RsiConversation.notifyStateInTransaction(db, correlationID)
    })
    const outcome = await curate({
      correlationID,
      requirements,
      note: typeof req.note === "string" ? req.note : undefined,
      window: op.result?.window as ObservationWindow | undefined,
      now: op.created_ms,
      operationID,
      ...scope,
      activeActivationID: req.expected.activationID,
      maxTier: (typeof req.maxTier === "number" ? req.maxTier : 2) as RsiTier,
      limits,
      abort: ctx.signal,
    })
    return publish(ctx, outcome.action === "noop" ? "noop" : "change", (db) => {
      if (outcome.action === "noop") {
        Store.finish(db, op, "noop", outcome.reasonCode, {
          audit: {
            title: "Gateway window curation: no evolution needed",
            summary: outcome.summary,
          },
          details: { curation: outcome.digest, summary: outcome.summary },
        })
        return
      }
      const now = Date.now()
      const childIdem = `curated:${operationID}`
      const childOp = insertChild(db, {
        id: crypto.randomUUID(),
        scope_key: scopeKey,
        correlation_id: correlationID,
        idem: childIdem,
        kind: "evolve",
        request: {
          scope: scope.scope,
          projectID: scope.projectID,
          expected: req.expected,
          idempotencyKey: childIdem,
          automatic: Boolean(req.automatic),
          ...(typeof req.note === "string" ? { note: req.note } : {}),
          mode: outcome.mode,
          maxTier: outcome.maxTier,
          ...(outcome.targetModules ? { targetModules: outcome.targetModules } : {}),
          curation: outcome.curation,
        },
        state: "queued",
        phase: "queued",
        due_ms: now,
        created_ms: now,
        updated_ms: now,
      })
      // The parent's finish schedules state.updated after the child insert commits.
      Store.finish(db, op, "done", "evolution_requested", {
        audit: {
          modules: outcome.targetModules,
          title: `Gateway window curation -> ${outcome.mode}`,
          summary: outcome.curation.summary,
        },
        details: {
          curation: outcome.curation,
          digest: outcome.digest,
          requestedOperationID: childOp.id,
          requestedMode: outcome.mode,
          targetModules: outcome.targetModules ?? [],
          maxTier: outcome.maxTier,
        },
      })
      if (options?.wake) {
        const wake = options.wake
        Database.effect(() => wake(childOp))
      }
    })
  }

  return { command, runCurator, proposalFor, modelContext, eligibleFamilies, checkBasis }
}

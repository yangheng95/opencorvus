# RSI-Native Gateway Genome & Automatic Skill Crystallization

> Owning code: `src/rsi/` · `src/session/{system,loop,llm,index}.ts` · `src/agent/` · `src/tool/{registry,skill,capability-inventory}.ts` · `src/skill/{skill,manager}.ts` · `src/hooks/index.ts` · `src/memory/cross-session-coordinator.ts` · `src/server/routes/{rsi,global,gateway}.ts`

## Core separation: Immutable Kernel vs. Mutable Harness Genome

OpenCorvus separates non-negotiable runtime invariants (**Immutable Kernel**) from versioned, evolvable harness behavior (**Mutable Harness Genome**):

1. **Immutable Kernel (never editable by any evolution loop)**
   - Permission and sandbox enforcement (`PermissionAuthority`, operating-system workspace/network boundaries, QuickJS WebAssembly memory/stack/CPU limits, credential redaction).
   - Canonical append-only execution facts (`MessageTable`, `PartTable`, `ToolPartRequestTable`, `ToolPartOutcomeTable`, `SessionEventTable`, `ProtocolEventTable`, `ProviderUsageEventTable`).
   - Holdout evaluation isolation through the authorized development evidence projection in `trace-projection.ts`.
   - The publication authority verifies operation and publication leases, compares activation identities and revisions, and commits the deployment with its audit sequence.

2. **Mutable Harness Genome (Git-backed layered overlay repositories)**
   - Physical repositories live at `Global.Path.data/genome/global` (**Global Genome**) and `Global.Path.data/genome/projects/<project_id>` (**Project Genome**). Every generation is an immutable Git commit with `genome.json` metadata at its root; Git object storage is the single source of truth for generation trees (`git ls-tree -r -z` + `git cat-file --batch`, cached in a bounded immutable LRU map; unreadable/corrupt commits surface typed `GenomeRepositoryCorruptError`).
   - Four evolvable asset classes share one repository format, diff surface, lineage graph, and atomic rollback contract:
     - **Prompts & Tool Guidance**: `prompts/system.txt`, `prompts/modes/{coding,chat,work,compaction,memory,prediction,title,explore}.txt`, `prompts/core/*-core.txt`, `prompts/tools/<tool_id>.txt` (guidance text only; Zod wire parameter schemas remain Kernel-owned), and model-family slices under `overrides/models/<family>/prompts/...`.
     - **Executable Skills**: `skills/<skill_name>/SKILL.md` (plus optional supporting files), validated with canonical `Skill.Definition`, atomically materialized via unique staging directory + rename, exposed with explicit `source_type: "genome"` provenance in `SkillManager`, and tracked through committed `rsi_skill_usage_event` facts.
     - **QuickJS WebAssembly Micro-Tools**: `micro-tools/<tool_id>.json` + `micro-tools/<tool_id>.ts`, validated by `Ajv` JSON Schema compilation and `sucrase` TypeScript compilation at Smoke Boot, dynamically mounted via `ExtensionHost` (`rsi:genome-micro-tools`), hashed into `ToolCapabilityInventory.snapshot().revision` so metadata edits never trigger `source_revision_conflict`, and executed in the shared QuickJS WebAssembly worker sandbox under `PermissionAuthority`.
     - **Declarative Lifecycle Hooks & Meta-Policies**: `hooks/hooks.json` (validated by canonical `DeclarativeHooks.DeclarativeHooksFileSchema`) and `meta/{proposer.md,skill-crystallizer.md,critic.md,policy.json}`.

## Layered overlay resolution and KV-cache prefix stability

Assets resolve deterministically across four precedence layers:

```text
resolveGenomeAsset(assetKey, { projectID, modelFamily, pin })
  = ProjectGenome(pin.projectCommit)
    ∘ GlobalModelFamilySlice(pin.globalCommit, modelFamily)
    ∘ GlobalGenome(pin.globalCommit)
    ∘ FactoryBuiltin(compiledBinary @ pin.factoryRevision)
```

- **Session-Pinned Generation Context**: On initial session turn execution (`SessionPrompt.loop`, `Orchestrator`, or `SystemPrompt.provider`), `ensureSessionGenomePin(...)` atomically persists or returns the winning `session_control` event (`control_kind: "genome_pin"`) in `SessionEventTable` capturing `{ global_activation_id, project_activation_id, global_commit, project_commit, project_id, model_family, model_id, api_model_id, factory_revision, config_revision }`. `Session.fork` inherits `genome_pin` inside the fork transaction. Turn execution wraps all downstream consumers (`SystemPrompt`, `PrimaryAssistantRegistry`, `HelperAgentRegistry`, `RuntimeTemplateRegistry`, `ToolRegistry`, `Skill`, `DeclarativeHooks`, and `RsiGenomeMicroToolExtension`) inside `GenomeTreeCache.providePin(pin, ...)`.
- **Project- and Generation-Isolated Caches**: `NativeAgentRegistryCache` and `Skill.catalogSources` mix `GenomeTreeCache.cacheIdentity(projectID)` into their cache digests, guaranteeing projects with identical config and distinct Project Genomes — or concurrent sessions pinned to different generations — never share cached agent or skill state.
- **Persistent Factory Escape Hatch**: Setting `OPENCORVUS_GENOME_MODE=factory` or rolling back the deployment to `"factory"` preserves `"factory"` as an explicit persistent state across `ensureInitialized()` without reseeding.

## Publication under OpenCorvus database epoch OCV2 version 19

`RsiPublicationAuthority` processes proposals from slow evolution, skill crystallization, pruning, manual edits and skill governance. `GenerationBasis` distinguishes the search parent from the deployed parent. The latter determines the physical Git parent, comparison baseline, change list and version notes. A factory baseline has no Git parent. Both the deployed and proposed behavior contribute to risk. The prior policy bounds changed logical assets and byte growth. A micro-tool implementation and descriptor count together.

| Tier | Surface |
| --- | --- |
| 1 | Skills, read-only micro-tools and memory prompts |
| 2 | Asynchronous non-blocking web hooks |
| 3 | System, tool and mode prompts and model-family overrides |
| 4 | Meta assets, blocking or executable hooks and writable micro-tools |

The publication operation seals a single comparison of the deployment and proposed tree. The reviewer receives both the stored and compiled changes, resource ownership and the full contracts of changed micro-tools. The review ceiling applies to that entire inspection. Removing a project override may expose inherited guidance.

Publication and approval both require at least ten eligible development families and ten independent holdout families on the target model. Skill and micro-tool changes count only fully exposed families. A larger evidence requirement from the operator or activated policy still applies. Smaller experiments retain their measurements and review outcome. They cannot be promoted.

Automatic learning schedules proposals and evaluations. The separate `projectAutoActivation` permission in operator policy is absent until explicitly granted for that project. Turning off automatic learning also revokes it. Global policy rejects a project activation grant. Operators must independently establish operational readiness before granting this permission. It applies only to tier 1 or 2 project candidates. Each candidate still needs at least 40 development and 30 holdout families. Only families with complete intervention evidence count toward approval, project benefit and cost, global project coverage and parent selection. The entire frozen plan must still meet regression and settlement checks. All candidate checks must pass, bounding domain regressions, and the existing per-family 95th percentile prefix growth limit is 3%. The quality route requires at least three percentage points of holdout improvement, a positive one-sided 95% resampled lower bound and cost per success growth at most 5%. The efficiency route requires a positive baseline cost and at least 10% savings per success. Retry costs count. Other eligible candidates require operator approval. Missing or incomplete evidence leaves an experimental generation with `evaluation_incomplete`. Approval requires a matching staged operation with complete evidence. A deployment or policy change supersedes dependent approvals. Only historical activations and factory recovery can be selected directly. Every rollback makes a new activation, including a return to identical content.

## Meta evaluation and search

The kernel intersects its limits with the operator's policy and the activated Genome. Cost ceilings take the minimum, evidence requirements the maximum, and module sets their intersection. Proposals use the prior limits. A policy change that widens its own budget or module set, weakens the evidence floor or loosens critical safety thresholds returns `policy_self_expansion`. The operator retains model, execution, approval and billing authority. A fourth-tier change requires explicit second-level approval.

For changes to `meta/*`, the deployed independent Critic reviews the original diff. Both arms then use the same authorized development evidence, catalog and wire model identities, per-arm ceiling and depth of two. The first pair of successors runs on development tasks. The second runs on independently assigned `meta_holdout` revisions. Each proposal opportunity counts even when the model elects to keep its parent. The unchanged tree remains the subject of comparison. Each arm must produce a real change at each depth to qualify. The operation reports the number of changes separately for each arm. Successors are isolated Git research objects. Only the original operation may request publication. A candidate Critic must additionally recognize the kernel's fixed adversarial cases and calibrated improvements, with repeated decisions. The kernel checks all 200 adversarial and incomplete cases, at least 90% acceptance on 100 valid cases and at least 98% repeat agreement. A passing result has no power to authorize itself.

Multi-dimensional Archive of Phenotypic Elites (MAP-Elites) groups complete, approved and activated comparisons by revision set, verifier, repetition counts, provider and request model, environment and deployed baseline. Each domain, efficiency and catalog model-family cell selects up to three distinct winners by quality, cost per success and prefix length. Search rotates among eligible cells and elites. A new proposal always compares against the current deployment. Reverted and staged generations do not qualify. There is no persistent search pointer.

Global skill and prompt qualification evaluates the same candidate tree across at least five independent projects and three task families. Each project contributes at least ten distinct authorized occurrences and at most 35% of the total. At least two projects must be entirely held out. A paired improvement must have a nonnegative one-sided 99% lower bound under project and family resampling. Promotion replaces the whole skill bundle. Model slices use the provider catalog family shared by the public and physical model identifiers. Slice-only changes require measured improvement on that family. A single-model evaluation cannot authorize mixed slice and shared edits.

## Operations, charges and health

`rsi_operation` owns request identity, attempts, cancellation and outcomes. A queued operation takes a 90-second lease, renewed every 30 seconds. The daemon, scoped recovery and final publication use 60-second leases renewed every 20 seconds. The publisher verifies both fences and the expected deployment within the write transaction. Recovery checks active execution ownership before resuming uncharged preparation. Shutdown stops admission, cancels running work and awaits settlement.

Under the operation accounting context, each streaming model step reserves its hard price bound after request preparation. The usage transaction links the provider receipt alongside Continuous Goal tracking. The day is fixed at admission in Coordinated Universal Time. Scope, operation, plan and optional gateway ceilings use integer microdollars. Zero permits proven free calls. Unknown prices fail admission. Sent calls without reliable billing remain uncertain. Reconciliation releases unsent holds. An overrun blocks further paid calls.

`rsi_runtime_health_event` deduplicates each activation, occurrence and scope. Stale pins remain separately attributable even after a return to the same commit. Only structured boot, resolution, contract and hook failures count toward the breaker. Verified turns reset the streak. A breaker request targets the specific failed activation and follows the publication transaction.

## Control plane and audit

Both `/global/rsi` and `/gateway/rsi` require explicit project identity (null for global), deployment reference and idempotency key on mutations. The reference carries scope key, activation identifier, commit and revision. Policy updates and asset edits are separate requests. Asynchronous submissions return 202 and an operation identifier. Read `/operations/:id` for progress and costs or submit `/operations/:id/cancel` to request cancellation. Approval, rollback and policy updates return 200 after settlement. Typed errors include correlation and retry information.

`rsi_audit_log` holds sanitized audit content. `rsi_event` links it to the operation and establishes durable cursor order. The event endpoint supports forward reads and the log endpoint supports older pages. Live notifications follow transaction commit. Settings and evolution bubbles use the deployment captured by the displayed item.

The only server-sent event (SSE) wake is `rsi.changed` with `seq` and `scopeKey`. Clients read `/events?after=...&limit=...` from a consistent snapshot. A filtered scan advances to the server's cursor even when no records match. `retainedFrom` is the earliest usable cursor. An older cursor yields 410 `event_cursor_expired` with the missing interval and history address. `recover=true` includes the current deployments and pending approvals. The notification inbox commits its cursor and items in one IndexedDB transaction scoped by database instance, principal and subscription. Reconnect, focus, connection heartbeats and committed wakes all use that feed. Critical items stay pinned. Ordinary project changes within 60 seconds share a group.

`/logs` orders by descending durable sequence and accepts `beforeSeq`, `operationID`, `correlationID` and `action`. Operation inspection follows the correlation across approval, run, charge, usage, activation and audit identities. A stale undo reports 409 `generation_not_head`. Explicit selection of a historical activation remains a separate recovery operation. `/revert` follows physical activation ancestry, checks the original change's transitive dependency closure against every later activation and applies its inverse to the current tree. Overlaps return 409 `revert_dependency_conflict` with affected paths and activation identifiers. Disjoint inverses enter normal evaluation as new candidates.

## Compiled behavior and replay

`EffectiveGenome` combines Factory, Global, the selected Global model slice and Project. Project model conditions are part of the Project layer. Skills replace entire bundles, micro-tools require both source and descriptor, and hooks merge by event and stable identity. Only Factory initializes policy defaults. The compiler applies explicit policy fields in precedence order. Invalid policy data raises `invalid_meta_policy`. The proposed policy takes effect after activation. Candidate skills resolve against the candidate catalog before role projection. Risk is the maximum of changed behavior on both sides and affected dependencies. The runtime records estimates for the prepared system and tool schemas. A replay compares these measurements at the 95th percentile and checks per-agent growth and capacity.

Version 18 preserves prior capsules and skill totals as archives. Families keep a fixed development or holdout assignment. Plans freeze revision content, snapshot, provider and model identities, verifier and price revisions, budget and deadline. Each arm uses its own temporary index, workspace, execution Session and pinned compiled assets. Replay tools require kernel file and network confinement. Native Windows restricted tokens cannot supply it and return `sandbox_unavailable`. An operator can submit `qualify` on the evolution endpoint with explicit source authorization, occurrence identifiers, a family and an independent verifier. The `artifact-content` checker (revision 1) checks text or structured JSON against Kernel-held expectations. A successful process exit alone cannot satisfy the artifact verifier. Tool cases require actual committed results. A rubric reviews the transcript with a streaming judge and requires evidence per dimension.

Qualification compares two identical deployments. The three repetitions on each side must agree. After quarantine, five repetitions are required. An independently verified snapshot transition may also establish a reproducible failure when every replay has a matching failed artifact check. Such attempts remain failed checks. Publication still requires successful candidate outcomes. The frozen plan records per-root step limits. A regular conversation has 20 model steps. A long task has 40, shared across the root, its orchestrator, delegated workers and subsequent wake-ups. A mission coordinates separate task roots under one replay deadline and cost ceiling.

Each run records its own attempt, verification evidence, final workspace identity and usage. Cancellation, timeout, budget, infrastructure failure and unstable baselines remain distinct outcomes. Unstable baseline revisions are quarantined. The settings overview reports both arms separately. Unattended release still requires independent real-world qualification.

## Execution feedback

Session reply completion, Task ingress disposition and Mission closure write observation operations under their terminal transactions. Stable event sequences delimit observations. Repeated observers share the same receipt. Replay sessions are excluded from production learning. The skill loader returns bundle identity and requirements. The completed tool writer records the load and its activation, and settlement associates later dependency use and verification separately. The `ablate` evolution mode compares the same task with and without the named skill, removing its exclusive tools and corresponding hooks from the experimental arm. The settings panel distinguishes loads, linked acceptance and paired contribution. Cache regressions require thirty comparable observations over fourteen days and three subsequent drops of at least fifteen percentage points exceeding three median absolute deviations.

## Replay ownership, attribution and recovery

Version 19 distinguishes a registered user project from an isolated replay checkout by its durable run reference. All replay sessions share the run fence, frozen genome and accounting scope. The temporary checkout can be removed after settlement while its transcript remains available. Cross-session consolidation and welcome suggestions use only registered projects for sources, execution directories and attribution. A replay cannot save global preferences. A cancellation fences claims, new sessions, retries and final writes across gateways. The earlier of the attempt and plan deadlines applies to new sessions, reservations, dispatch and settlement. Uncertain calls retain their individual records. Only a quote and reservation both explicitly priced at zero can be nonblocking while uncertain.

A task observation follows the disposition to its executing control session. A mission outcome identifies the actual completion or block receipt. An administrative close must not duplicate an accepted outcome. Inputs for replay come from user-authored turns. The orchestrator supplies control messages during execution. With snapshot capture enabled the first model step freezes the source tree even for read-only work.

The settings workspace form selects a completed user turn from the active project. It requires explicit project or global authorization, a task family, an evaluation bucket, a relative file path and the expected text or structured result. The source list is independent of development evidence. Authorization and successful qualification both precede automatic learning. Project, asset and gateway identity scope unsaved edits. Version conflicts retain the original, deployed and edited text for review.

For a manual micro-tool edit, the descriptor path `micro-tools/<id>.json` determines the companion implementation. The optional `microToolSource` input on `assets/edit` writes both files in one candidate. Removing both uses null for the descriptor and its companion. A changed micro-tool requires recorded use in both development and holdout tasks. Each changed skill must be loaded and its declared dependencies exercised. Natural tool use and independent contract checks have separate receipts.

A workspace proof uses a verified recovery on a matching artifact, or explicit `snapshot_transition` with the initial snapshot tree as failure reference and the final assistant message as success reference. The latter runs the same checker on both trees. A rubric binds each required final text reference to its original turn and resolves it to the new answer from that turn. The judge receives the actual file patch. Micro-tool cases compare typed values and distinct invocation receipts. Skill comparison requires a demonstrated change in the loaded bundle with evidence of declared tool use.

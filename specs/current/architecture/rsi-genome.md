# RSI-Native Gateway Genome & Automatic Skill Crystallization

> Owning code: `src/rsi/` · `src/session/{system,loop,llm,index}.ts` · `src/agent/` · `src/tool/{registry,skill,capability-inventory}.ts` · `src/skill/{skill,manager}.ts` · `src/hooks/index.ts` · `src/memory/cross-session-coordinator.ts` · `src/server/routes/{rsi,global,gateway}.ts`

## Core separation: Immutable Kernel vs. Mutable Harness Genome

OpenCorvus separates non-negotiable runtime invariants (**Immutable Kernel**) from versioned, evolvable harness behavior (**Mutable Harness Genome**):

1. **Immutable Kernel (never editable by any evolution loop)**
   - Permission and sandbox enforcement (`PermissionAuthority`, operating-system workspace/network boundaries, QuickJS WebAssembly memory/stack/CPU limits, credential redaction).
   - Canonical append-only execution facts (`MessageTable`, `PartTable`, `ToolPartRequestTable`, `ToolPartOutcomeTable`, `SessionEventTable`, `ProtocolEventTable`, `ProviderUsageEventTable`).
   - Holdout evaluation isolation (`.rsi-view/` exposes only `hot` development capsules; `anchor_holdout` and `ood_holdout` capsules execute exclusively inside the Kernel's isolated evaluator `RsiEvaluator`).
   - Cross-process publication ownership via durable `ControlLease` (`lifecycle` / `rsi:publish:<scopeKey>` and `automation` / `rsi:daemon:global`), pure Git plumbing object creation (zero shared mutable working-tree checkouts), optimistic Compare-and-Swap (`expectedActiveCommit`), canonical runtime Smoke Boot verification, provider-ledger-reconciled daily monetary budget reservations, and commit-bound automatic circuit-breaker rollback (`active_commit` -> `last_known_good_commit` or explicit persistent `"factory"` state).

2. **Mutable Harness Genome (Git-backed layered overlay repositories)**
   - Physical repositories live at `Global.Path.data/genome/global` (**Global Genome**) and `Global.Path.data/genome/projects/<project_id>` (**Project Genome**). Every generation is an immutable Git commit with `genome.json` metadata at its root; Git object storage is the single source of truth for generation trees (`git ls-tree -r -z` + `git cat-file --batch`, cached in a bounded immutable LRU map; unreadable/corrupt commits surface typed `GenomeRepositoryCorruptError`).
   - Four evolvable asset classes share one repository format, diff surface, lineage graph, and atomic rollback contract:
     - **Prompts & Tool Guidance**: `prompts/system.txt`, `prompts/modes/{coding,chat,work,compaction,memory,prediction,title,explore}.txt`, `prompts/core/*-core.txt`, `prompts/tools/<tool_id>.txt` (guidance text only; Zod wire parameter schemas remain Kernel-owned), and model-family slices under `overrides/models/<family>/prompts/...`.
     - **Executable Skills**: `skills/<skill_name>/SKILL.md` (plus optional supporting files), validated with canonical `Skill.Definition`, atomically materialized via unique staging directory + rename, exposed with explicit `source_type: "genome"` provenance in `SkillManager`, and tracked in `rsi_skill_telemetry`.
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

- **Session-Pinned Generation Context**: On initial session turn execution (`SessionPrompt.loop`, `Orchestrator`, or `SystemPrompt.provider`), `ensureSessionGenomePin(...)` atomically persists or returns the winning `session_control` event (`control_kind: "genome_pin"`) in `SessionEventTable` capturing `{ global_commit, project_commit, project_id, model_family, factory_revision }`. `Session.fork` inherits `genome_pin` inside the fork transaction. Turn execution wraps all downstream consumers (`SystemPrompt`, `PrimaryAssistantRegistry`, `HelperAgentRegistry`, `RuntimeTemplateRegistry`, `ToolRegistry`, `Skill`, `DeclarativeHooks`, and `RsiGenomeMicroToolExtension`) inside `GenomeTreeCache.providePin(pin, ...)`.
- **Project- and Generation-Isolated Caches**: `NativeAgentRegistryCache` and `Skill.catalogSources` mix `GenomeTreeCache.cacheIdentity(projectID)` into their cache digests, guaranteeing projects with identical config and distinct Project Genomes — or concurrent sessions pinned to different generations — never share cached agent or skill state.
- **Persistent Factory Escape Hatch**: Setting `OPENCORVUS_GENOME_MODE=factory` or rolling back `active_commit` to `"factory"` preserves `"factory"` as an explicit persistent state across `ensureInitialized()` without reseeding.

## Four-tier blast-radius governance

| Tier | Mutable surface | Promotion contract |
| --- | --- | --- |
| **Tier 1** | `skills/**`, read-only `micro-tools/**`, `prompts/modes/memory.txt` | Fast-loop or slow-loop; slow-loop L1 auto-activation requires Smoke Boot + non-regressing measured evaluation (`evaluation_status = "evaluated"`) + Critic `"approved"`; unevaluated slow-loop candidates stage as `staged_l2` |
| **Tier 2** | Non-blocking async HTTP-only `hooks/hooks.json` | Slow-loop; requires Smoke Boot + non-regressing measured evaluation + Critic `"approved"` |
| **Tier 3** | `prompts/system.txt`, `prompts/modes/{coding,chat,work,compaction,prediction,title,explore}.txt`, `prompts/core/**`, `prompts/tools/**`, `overrides/models/**` | Slow-loop only; requires Smoke Boot + measured evaluation + Critic `"approved"` + explicit operator `L2` promotion (`staged_commit`); applies only to newly created sessions |
| **Tier 4** | `meta/**`, command-executing or blocking `hooks/hooks.json`, writable `micro-tools/**` | Requires Smoke Boot + measured evaluation + Critic `"approved"` + explicit operator `L2` promotion |

## Dual-speed regularized RSI loop & automatic skill crystallization

1. **Occurrence-exact zero-cost friction & telemetry collection (`FrictionCollector`)**
   - Observes settled root sessions (both `idle` and `terminal` states) incrementally using a durable `rsi_observation_cursor` watermark (`from_seq`..`through_seq`) committed atomically in the same transaction as `rsi_friction_event` and `rsi_skill_telemetry`, reading the most recent 120 chronological messages so session continuations never lose late repairs and repeated observations never double-count.
   - Detects `tool_error_storm`, `repeat_call_loop`, `human_correction`, and `cache_hit_drop` directly from `SessionEventLog.evaluateHarnessScorecard` and recent messages, distilling recurring friction into runnable/rubric `rsi_eval_capsule` records (`hot` -> `anchor_holdout` / `ood_holdout` across projects).
   - Attributes settled outcomes strictly to completed primary `skill` / `mission_skill` loads (excluding supporting-file reads and errored loads), keeping `win_rate` bounded in `[0, 1]`, and increments `reverted_count` on generation rollback.

2. **Fast loop: Automatic Skill Crystallization (`SkillCrystallizer`)**
   - Triggered asynchronously during `CrossSessionMemoryCoordinator.syncProject` on settled root sessions that overcame multi-step execution friction or received durable procedural user corrections.
   - Reserves daily budget atomically via `GenomeRepository.reserveBudget` and reconciles actual spend against `ProviderUsageEventTable`.
   - Streams a structured decision (`noop | create | refine | crystallize_micro_tool`) via `LLM.stream`, preserves existing validated frontmatter on `refine`, validates via canonical Smoke Boot, records honest `evaluation_status` / `pass_rate` (never fabricating `1.0`), commits Tier 1 Project Genome revisions, and evaluates lifecycle transitions strictly within the owning scope.

3. **Slow loop: Isolated Kernel Evaluator, Fail-Closed Critic & Durable Gateway Daemon (`RsiEvaluator`, `RsiEvolutionEngine`, `GatewayRsiDaemon`)**
   - `GatewayRsiDaemon` runs scheduled sleep-time maintenance under a durable `ControlLease` (`automation` / `rsi:daemon:global`), stops cleanly on server shutdown (`Server.quiesce`), resolves projects via canonical `Project.findByRegisteredDirectory`, runs project jobs under `runWithInitializedIndependentProject`, and runs global model calls via `Provider.getModelGlobal` + `LLM.stream({ globalScope: true })`.
   - `.rsi-view/` materializes `archive/<commit>/{generation.json,diff.patch}`, `traces/<sessionID>/{raw_messages.jsonl,timeline.jsonl,scorecard.json}`, `traces/friction_clusters.json`, `skills/telemetry.json`, and `eval_bank/dev/<id>.json` (physically excluding `anchor_holdout` and `ood_holdout`) so the Meta-Engineer inspects raw execution evidence directly.
   - `RsiEvaluator.evaluateGeneration` executes immutable parent vs. candidate generations against real capsules (`command` sandboxed process oracle, `micro_tool_check` QuickJS WASM execution oracle, or `rubric` streaming replay + fail-closed independent judge), returning explicit `evaluationStatus: "unevaluated"` (`rate: null`) when a scope has zero capsules, when execution is aborted before completing the plan, or when any capsule encounters an infrastructure error.
   - The independent **Critic** inspects the complete unified Git diff from the active deployment baseline to the candidate and fails closed (`verdict: "inconclusive"`, `status: "rejected"`) on parse/schema errors or oversized diffs — never manufacturing approval.
   - **Pareto & Publication Guards**: Only previously activated/approved (`active` / `pareto`) evaluated generations enter `pareto_commits` (excluding unapproved `staged_l2`, `experimental`, `rejected`, and `rolled_back` commits); `commitCandidate` computes effective blast-radius tier against the active deployment baseline; `promoteCommit` strictly verifies current `staged_l2` eligibility; `rollback` restricts commit targets to previously activated generations while keeping `"factory"` recovery reachable even if `active_commit` is corrupt; `verifyGenomeSmokeBoot` validates candidate budgets against the prior active tree's `meta/policy.json` (and project seeds inherit Global `meta/policy.json`).
- **Ablation Pruner** computes required tier from actual removed paths and compares full layered effective behavior before vs. after deletion before pruning `prune_candidate` skills or redundant shadow overrides.
- **Commit-Bound Circuit Breaker**: `SessionPrompt.loop` reports turn health via `GenomeRepository.recordSessionTurnHealth` bound to the session's pinned `(globalCommit, projectCommit)`. Verified healthy runs increment `active_commit_verified_runs` while preserving `last_known_good_commit` as the prior verified recovery commit (advancing `last_known_good_commit` only when a subsequent commit activates after verified healthy runs); stale reports and duplicate `occurrenceID`s are ignored; consecutive failures on `active_commit` atomically roll back without overwriting immutable `critic_notes`, increment `reverted_count` for affected skills, and recompute the Pareto frontier.

## Coordinated multi-module evolution, live bubbles, and durable audit log

1. **Coordinated Multi-Module Atomic Evolution**:
   - A single slow-loop evolution cycle can mutate multiple modules atomically inside one Git commit (`prompt`, `skill`, `micro_tool`, `hook`, `meta` — up to `max_changed_assets_per_cycle`, default `8`, ceiling `16`, and up to `max_net_byte_growth`, default `32 KB`), enabling coordinated upgrades (for example: crystallizing a QuickJS micro-tool + updating the corresponding tool guidance prompt + adding a companion Skill in one coherent commit).
   - Callers (`POST /global/rsi/evolve` and `POST /gateway/rsi/evolve`) may optionally pass `targetModules` (`RsiAssetKind[]`) to focus or authorize multi-module evolution; Smoke Boot validates the full multi-module commit atomically, assigns `requiredTier` as the highest tier across all changed modules, and Git rollback reverts all co-evolved modules together without partial skew.
   - Every generation records human-readable `version_notes` (版本说明: concise multi-module release notes detailing what changed, why, and expected behavior) alongside `title`, `hypothesis`, and `changed_assets`.

2. **Real-Time Evolution Bubble & Version-Notes Rollback**:
   - Canonical `BusEvent` definitions in `src/rsi/events.ts` (`rsi.genome.evolved` and `rsi.audit.recorded`) stream over `/global/event` SSE via `GlobalBus`.
   - Whenever any Genome commit activates, stages for L2 approval, crystallizes a skill, prunes bloat, promotes, or rolls back (manual or circuit breaker), the backend broadcasts `rsi.genome.evolved` carrying `{ scope, projectID, action, outcome, tier, origin, commitSha, previousCommitSha, title, versionNotes, modules, changedAssets, canRollback, requiresApproval }`.
   - Overlay mounts a workspace-level `RsiEvolutionBubbleHost` subscribing to `/global/event` that surfaces a live evolution bubble showing affected module chips and version notes, with direct one-click **Rollback to previous version** (via `POST /global/rsi/rollback` bound to the event's `projectID` and `expectedActiveCommit` CAS so rollback works even from the Home screen or another workspace), **Approve & Activate** (for staged L2 commits), or **Inspect in Settings**. Inside `RsiGenomePanel` Lineage, every previously activated historical commit card renders its version notes and supports rolling back directly to that commit.

3. **Complete Durable Audit Log (`rsi_audit_log`)**:
   - Every RSI operation across all entry points — evolution cycles (including `noop`, `skipped`, `rejected`, `budget_exhausted`, `staged_l2`, `activated`), skill crystallization, ablation pruning, manual commits and asset edits, settings/policy updates (capturing exact before/after values), L2 promotions, manual rollbacks, circuit-breaker rollbacks, skill governance actions, and scheduled daemon maintenance — writes a sanitized, immutable row to `rsi_audit_log` (delivered in `OCV2` v16 `RSI_AUDIT_AND_NOTES_DDL` alongside `rsi_genome_generation.version_notes`, preserving `OCV2` v15's 5 base tables), emits a structured runtime log (`service: "rsi.audit"`), and publishes `rsi.audit.recorded`.
   - Exposed via `GET /global/rsi/logs` and `GET /gateway/rsi/logs` and rendered in the **Audit Logs** tab of `RsiGenomePanel`.

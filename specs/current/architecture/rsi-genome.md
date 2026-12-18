# RSI-Native Gateway Genome & Automatic Skill Crystallization

> Owning code: `src/rsi/` · `src/session/system.ts` · `src/agent/` · `src/tool/registry.ts` · `src/skill/skill.ts` · `src/hooks/index.ts` · `src/memory/cross-session-coordinator.ts` · `src/server/routes/{global,gateway}.ts`

## Core separation: Immutable Kernel vs. Mutable Harness Genome

OpenCorvus separates non-negotiable runtime invariants (**Immutable Kernel**) from versioned, evolvable harness behavior (**Mutable Harness Genome**):

1. **Immutable Kernel (never editable by any evolution loop)**
   - Permission and sandbox enforcement (`PermissionAuthority`, operating-system workspace/network boundaries, QuickJS WebAssembly memory/stack/CPU limits, credential redaction).
   - Canonical append-only execution facts (`MessageTable`, `PartTable`, `ToolPartRequestTable`, `ToolPartOutcomeTable`, `SessionEventTable`, `ProtocolEventTable`, provider usage ledger).
   - Holdout evaluation isolation (`.rsi-view/` exposes only `hot` development capsules; `anchor_holdout` and `ood_holdout` capsules execute exclusively inside the Kernel's isolated evaluator).
   - Atomic generation pointer switching, Smoke Boot verification, daily monetary budget ceiling, and automatic circuit-breaker rollback (`active_commit` -> `last_known_good_commit` or `"factory"`).

2. **Mutable Harness Genome (Git-backed layered overlay repositories)**
   - Physical repositories live at `Global.Path.data/genome/global` (**Global Genome**) and `Global.Path.data/genome/projects/<project_id>` (**Project Genome**). Every generation is an immutable Git commit with `genome.json` metadata at its root.
   - Four evolvable asset classes share one repository format, diff surface, lineage graph, and atomic rollback contract:
     - **Prompts & Tool Guidance**: `prompts/system.txt`, `prompts/modes/{coding,chat,compaction,memory,prediction,title,explore}.txt`, `prompts/core/*-core.txt`, `prompts/tools/<tool_id>.txt` (guidance text only; Zod wire parameter schemas remain Kernel-owned), and model-family slices under `overrides/models/<family>/prompts/...`.
     - **Executable Skills**: `skills/<skill_name>/SKILL.md` (plus optional `references/**` and `examples/**`), carrying structured trigger signatures, procedures, known pitfalls, verification checks, and Kernel-recorded `rsi_skill_telemetry`. Genome skill revisions may override built-in skills cleanly.
     - **QuickJS WebAssembly Micro-Tools**: `micro-tools/<tool_id>.json` + `micro-tools/<tool_id>.ts`, dynamically mounted via `ExtensionHost` (`rsi:genome-micro-tools`) and executed in the shared QuickJS WebAssembly worker sandbox without direct filesystem, process, or network access; every bridged host tool call passes `PermissionAuthority`.
     - **Declarative Lifecycle Hooks & Meta-Policies**: `hooks/hooks.json` (validated by `DeclarativeHooksFileSchema`), `squads/**` routing/topology overlays, and `meta/{proposer.md,skill-crystallizer.md,critic.md,policy.json}` (enabling metacognitive self-improvement of the RSI engine itself).

## Layered overlay resolution and KV-cache prefix stability

Assets resolve deterministically across four precedence layers:

```text
resolveGenomeAsset(assetKey, { projectID, modelFamily, pin })
  = ProjectGenome(pin.projectCommit)
    ∘ GlobalModelFamilySlice(pin.globalCommit, modelFamily)
    ∘ GlobalGenome(pin.globalCommit)
    ∘ FactoryBuiltin(compiledBinary)
```

- **Session-Pinned Generation**: On initial session prompt assembly, `GenomeOverlayResolver.ensureSessionPin(sessionID, projectID, modelFamily)` records one immutable `session_control` event (`control_kind: "genome_pin"`) in `SessionEventTable` capturing `{ global_commit, project_commit, model_family }`. Subsequent turns in that session read the pinned commits rather than live mutable pointers, preserving Byte-0 KV (Key-Value) prompt-cache prefix stability across multi-hour runs while guaranteeing exact historical replay.
- **Factory Escape Hatch**: Setting `OPENCORVUS_GENOME_MODE=factory` bypasses both overlay repositories and resolves strictly from `FactoryBuiltin`.
- **In-Memory Commit Cache**: Commit trees are loaded once per `(scopeKey, commitSha)` into an immutable bounded LRU (Least Recently Used) map so turn assembly performs zero per-turn Git subprocess or disk reads.

## Four-tier blast-radius governance

| Tier | Mutable surface | Promotion contract |
| --- | --- | --- |
| **Tier 1** | `skills/**`, read-only `micro-tools/**`, `prompts/modes/memory.txt` | Fast-loop or slow-loop; auto-activates after Smoke Boot + non-regressing evaluation, with 1-click rollback |
| **Tier 2** | `squads/**`, diagnostic/advisory `hooks/hooks.json` | Slow-loop; auto-activates after Smoke Boot + Holdout evaluation + independent Critic approval |
| **Tier 3** | `prompts/system.txt`, `prompts/modes/{coding,chat,compaction,prediction,title,explore}.txt`, `prompts/core/**`, `prompts/tools/**`, `overrides/models/**` | Slow-loop only; requires Smoke Boot + full Holdout evaluation + Critic approval + staged `L2` operator promotion (`staged_commit`); applies only to newly created sessions |
| **Tier 4** | `meta/**`, blocking/mutating `hooks/hooks.json`, writable `micro-tools/**` | Requires Smoke Boot + Holdout evaluation + Critic approval + explicit operator `L2` promotion |

## Dual-speed regularized RSI loop & automatic skill crystallization

1. **Zero-cost friction & telemetry collection (`FrictionCollector`)**
   - Observes settled root sessions using `SessionEventLog.evaluateHarnessScorecard` and tool/message facts without extra LLM (Large Language Model) calls, recording clustered `rsi_friction_event` rows (`tool_error_storm`, `repeat_call_loop`, `human_correction`, `post_session_git_edit`, `verifier_rejection`, `cache_hit_drop`).
   - Distills recurring friction clusters and explicit operator corrections into `rsi_eval_capsule` (`hot`, `anchor_holdout`, `ood_holdout`).
   - Tracks `SkillTool` loads and settled session outcomes in `rsi_skill_telemetry` (`invocations`, `helped_count`, `failed_count`, `reverted_count`, `avg_token_overhead`).

2. **Fast loop: Automatic Skill Crystallization (`SkillCrystallizer`)**
   - Triggered asynchronously during `CrossSessionMemoryCoordinator.syncProject` on settled root sessions that either overcame multi-step execution friction (`completed` after multi-tool retries/repairs) or received durable procedural guidance from the user.
   - Streams a structured decision (`noop | create | refine | crystallize_micro_tool`) via `LLM.stream`, validates the candidate through `verifyGenomeSmokeBoot`, commits a Tier 1 generation to the Project Genome, and registers `experimental` telemetry.
   - High-win-rate skills (`invocations >= 3`, `win_rate >= 0.75`) transition to `active`; cross-project sanitized skills become eligible for Global Genome promotion; unused or negative-net-value skills transition to `prune_candidate`.

3. **Slow loop: Gateway Sleep-Time Regularized Evolution (`GatewayRsiDaemon` & `RsiEvolutionEngine`)**
   - Aggregates friction clusters across all registered projects in the Global Gateway control plane.
   - Materializes `.rsi-view/` (`archive/`, `traces/`, `skills/telemetry.json`, `eval_bank/dev/`) so the Meta-Engineer inspects raw failure timelines and prior candidate diffs directly without multi-agent summary loss.
   - Enforces RRSI (Regularized Recursive Self-Improvement) structural discipline: Pareto-frontier parent selection, annealed per-cycle edit budgets (`max_changed_assets <= 2`), isolated Holdout evaluation, an independent **Critic** screening overfitting and cross-project path leakage, and periodic **Ablation Pruner** cycles that delete low-utility skills or redundant prompt text whenever Holdout scores hold steady.

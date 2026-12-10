---
title: "One Run, Everything Resolved: How Upgraded OpenCorvus Built, Tested, Repaired, and Shipped a 104 KB Playable Game With Zero Manual Patching"
description: "First we let Obsidian Bastion expose six real harness bugs; after landing six hardening commits, we re-ran the exact same specification cleanly—3h 28m, 1,357 turns, 0 errors, 87.2% KV cache, 8 isolated worktrees, 46/46 independent tests, an in-run Chrome repair pass, and a 104 KB live playable game."
locale: "root"
key: "obsidian-bastion"
category: "cases"
order: 0
eyebrow: "Engineering · One-Run Delivery"
publishedAt: "December 11, 2026"
readingTime: "9 min read"
featured: true
editorial: true
heroImage: "/media/showcase/case-obsidian-bastion-combat.png"
heroAlt: "Obsidian Bastion v2 live combat on Shattered Crossing: upper lava bridge collapsed, enemy column rerouting south, and an elevated mortar firing a parabolic shell"
heroCaption: "Shipped straight from one uninterrupted run with zero manual patching: 104 KB zero-dependency playable build with live 60 MW power grid, parabolic ballistics, bridge-demolition rerouting, and 46/46 independent tests."
primaryHref: "/games/obsidian-bastion/"
primaryLabel: "Play Obsidian Bastion Live (104 KB)"
caseHref: "/cases/obsidian-bastion/"
caseLabel: "Inspect single-run telemetry & 46-test archive"
ctaKicker: "Play the One-Run Release & Inspect Every Metric"
ctaText: "Launch the 104 KB zero-dependency browser build of Obsidian Bastion directly, or inspect the 1,357-turn zero-error trace, 46 independent tests, and six harness-hardening commits."
---

If you want to know whether a multi-agent engineering harness can truly deliver **“one run, everything resolved”**, don't test it on a twenty-line toy puzzle—hand it a full specification for a strategy game with coupled parabolic ballistics, a multi-hop power grid, a deterministic 60 Hz engine, procedural Web Audio, six authored campaigns, three multi-phase bosses, and a live Map Editor, and add two strict rules: **zero third-party runtime libraries, and the run must author independent tests, inspect visible Chrome screenshots, repair whatever it finds, and package the release itself.**

That was the exact commissioning brief (`GAME_BRIEF.md`) we gave OpenCorvus running **`openai/gpt-6.2-sol`** on **`builtin/advanced`**:

> **From one `GAME_BRIEF.md`, build *Obsidian Bastion* from scratch in pure TypeScript + Canvas2D + Web Audio with zero runtime dependencies: parabolic gravity ballistics, three-stage rock fracturing and bridge demolition with live flow-field rerouting, a manually wired 60 MW power grid, six bilingual campaigns + Endless Siege + three multi-phase bosses, a real-time Map Editor with `OB1` share codes, independent headless tests, and visible-Chrome visual review and repair.**

The result is live right now in your browser: a **104 KB** static bundle (`19` source files, `3,331` LOC) backed by **46 / 46 independent deterministic tests (1,513 assertions)**—produced inside **one uninterrupted 3h 28m run with `0` errors, `0` `MessageAbortedError`, `87.2%` KV prompt-cache hit rate, and zero manual code edits.**

Getting there took two chapters: letting v1 break our harness in daylight, fixing all six real root causes, and then proving the upgraded harness end-to-end in a single clean run.

## Act I: What broke during our v1 stress test

On our initial v1 run, opening the live workbench immediately surfaced trouble: implementation engineers were being spawned repeatedly, detached background workers vanished mid-edit, and token usage outpaced actual code progress.

Auditing SQLite event logs and raw model payloads exposed **four concrete harness defects** underneath:

1. **Abort cascades across detached background workers**: a single wake-cycle abort on the coordinator propagated into parallel specialist sessions and killed healthy work mid-flight.
2. **Zero Key-Value (KV) prompt-cache reuse**: dynamic fields near the front of compaction and orchestrator system prompts—compounded by missing `promptCacheKey` propagation on OpenAI/GPT-6.x requests—invalidated prefix caches on every turn.
3. **Concurrent directory collisions**: multiple write-capable workers edited the same checkout simultaneously without `managed_worktree` isolation, trampling intermediate files.
4. **Coordination bandwidth tax & opaque handoff noise**: pulling full worker transcripts back into the coordinator triggered same-source compaction thrashing and leaked internal handoff summaries onto the user chat surface.

## Act II: Auditing against Claude Code, Codex, and DeepSeek Harness—and landing six commits

Instead of paper-patching one game prompt, we audited OpenCorvus head-to-head against **Claude Code**, **OpenAI Codex**, and **DeepSeek Harness** across caching, mid-stream durability, worktree isolation, context hygiene, extensibility, and sandboxing, landing **six consecutive production commits on `main`**:

- **Bounded projection & clean conversation view (`7ecb29dac`, `32373766a`)**: bounded orchestrator projection references to eliminate same-source compaction thrashing, folded internal compaction handoffs out of user-facing timelines, and deduplicated identical build-polling events.
- **Worker isolation & KV prefix stability (`878744c42`)**: isolated detached workers from single-wake aborts and stabilized static system prefixes.
- **Half-stream resume, worktree guards, compact digests, Hooks & OS Sandbox (`37ac8f778`, `f4c0f2cf6`)**: durably sealed half-streamed tool calls for automatic resume, guarded concurrent writes with `managed_worktree` isolation, added compact `digest` / `reads_only` reads for `read_agent_message`, and shipped declarative lifecycle Hooks plus cross-platform Operating System (OS) sandboxing.
- **Full `promptCacheKey` routing, context diagnostics, turn rewind & bidirectional `MEMORY.md` (`43c176afb`, `7aafa95d6`)**: fixed cache-key propagation across OpenAI/Azure/OpenCorvus (including GPT-6.x), added `opencorvus session context` and `opencorvus session rewind --fork`, opt-in `persist_env`, unified file-write sandbox guards, and bidirectional `.opencorvus/MEMORY.md`.

## Act III: Re-running the exact brief—one run, everything resolved

There is only one honest test of a harness overhaul: drop the exact same `GAME_BRIEF.md` into a fresh directory on the upgraded runtime, keep our hands off the keyboard, and measure whether one uninterrupted Mission solves everything.

<figure class="story-fig">
  <img src="/media/showcase/case-obsidian-bastion-workbench-en.png" alt="OpenCorvus Obsidian dark workbench ingesting GAME_BRIEF.md and kicking off the single-run Obsidian Bastion delivery workflow" />
  <figcaption>Inside the OpenCorvus workbench (<code>openai/gpt-6.2-sol</code>): one <code>GAME_BRIEF.md</code> launches <code>builtin/advanced</code> end-to-end across requirements, architecture, implementation, 46 independent tests, and visible-Chrome repair.</figcaption>
</figure>

Every single metric from `tsk_g00VdPB5IZ00nRDtX1od` sits directly in the SQLite execution ledger:

- **3 hours 28 minutes (`208.3` min) in one uninterrupted run**: **20 agent sessions**, **1,357 assistant turns**;
- **`0` errors and `0` `MessageAbortedError`**: zero spurious worker cancellations and zero runtime crashes;
- **`87.2%` KV Prompt Cache hit rate**: `140.4M` cached read tokens out of `160.9M` total input tokens, paired with **99 live tool-context prunes**;
- **`8` isolated Git worktrees**: core physics, Canvas2D rendering, procedural audio, bilingual shell, and Map Editor advanced concurrently with zero file clobber;
- **Independent `46 / 46` deterministic tests (`1,513` assertions)**: an isolated `test-engineer` authored four positive contract suites straight from `REQ-1..REQ-31` plus a strict browser-free `ES2022` core typecheck;
- **In-run self-critique, repair, and re-verification**: after manually playing the build in visible Chrome and inspecting every capture, the independent reviewer flagged four real UX/visual polish issues (bridge warning placement and pause retention, editor erase messaging, impact plume visibility, and late boss surge cues). Inside the very same run, the squad repaired all four, re-ran `46/46` tests, inspected 22 fresh screenshots, and packaged the **`104 KB` static release**.

Equally telling was where the independent reviewer drew an honest boundary: even with all 46 tests, strict typechecks, and 22 inspected Chrome captures green, it refused to fabricate human auditory sign-off for `REQ-22` (whether combat cues sound distinct and boss music noticeably intensifies to a human ear), leaving that human judgment explicitly flagged rather than faking a green badge.

## Act IV: Inside the 104 KB zero-dependency release

Click into `/games/obsidian-bastion/` right now to test what one uninterrupted run shipped:

- **Tactical terrain that rewrites the battlefield**: on *Shattered Crossing*, demolishing the upper lava bridge safely evacuates enemies on the span to the adjacent bank and recomputes the live flow field down the southern crossing—while attempting to destroy the sole remaining safe route is atomically held with a clear notice. Elevated terraces add `×1.20` range; craters slow ground units to `0.75×`.
- **A live power grid worth defending**: starting at `60 MW`, players wire anchors manually across chasms to Relays and `+40 MW` Geothermal Reactors while Saboteurs and Artillery target outer nodes. Pressing `E` triggers **Surge** (`1.45×` cadence for 480 ticks).
- **Six bilingual campaigns, three bosses, and a live `OB1` Map Editor**: three biomes culminate in Level 6 *Obsidian Citadel* against three-phase **Dreadnought Leviathan**, while the built-in Map Editor validates routes live (`Map valid · Ready to test`), enters instant **Test Play**, and imports/exports canonical UTF-8 `OB1` share codes.

<figure class="story-fig">
  <img src="/media/showcase/case-obsidian-bastion-citadel.png" alt="Level 6 Obsidian Citadel live battle with Phase 3 Dreadnought Leviathan, 99/100 MW radial power grid, and Surge 8s active" />
  <figcaption>Level 6 <em>Obsidian Citadel</em>: a 99/100 MW radial power grid surging at 1.45× cadence against Phase 3 Dreadnought Leviathan. Every SFX and adaptive track is synthesized live via Web Audio—total bundle size is 104 KB.</figcaption>
</figure>

<figure class="story-fig">
  <img src="/media/showcase/case-obsidian-bastion-editor.png" alt="Obsidian Bastion built-in live Map Editor showing route validation, Test Play, and OB1 share code import/export" />
  <figcaption>The built-in live Map Editor checks path reachability in real time (<code>Map valid · Ready to test</code>), launches instant <code>Test Play</code>, and round-trips compact UTF-8 <code>OB1</code> share codes.</figcaption>
</figure>

## What actually makes “one run, everything resolved” possible

Most agent demos impress in minute one and fall apart in hour three. Crossing the gap takes disciplined runtime infrastructure: isolated worktrees, non-cascading abort boundaries, sustained prefix caching, live tool-context pruning, independent verification, and in-run self-repair.

That is the bar OpenCorvus builds toward: **give it one clear specification, let one continuous run resolve every verifiable engineering problem end-to-end, and keep every remaining human boundary completely honest.**

---
title: "We Asked OpenCorvus to Build a Destructible-Terrain Strategy Game. It Broke Our Harness—And Made Us Fix Six Real Bugs."
description: "How commissioning a zero-dependency ballistic power-grid game on GPT-6.2 Sol exposed five-worker abort cascades, zero KV cache reuse, and concurrent directory collisions—and drove six production commits that hardened OpenCorvus into a playable 116 KB browser game."
locale: "root"
key: "obsidian-bastion"
category: "cases"
order: 1
eyebrow: "Engineering · Harness Stress-Test"
publishedAt: "December 10, 2026"
readingTime: "9 min read"
featured: false
editorial: true
heroImage: "/media/showcase/case-obsidian-bastion-combat.png"
heroAlt: "Obsidian Bastion live combat on Shattered Crossing showing golden multi-hop power links, parabolic mortar fire, twin lava bridges, and 9-slot tactical build dock"
heroCaption: "The delivered 116 KB zero-dependency playable build of Obsidian Bastion: live 41/60 MW power-grid topology, gravity-arc ballistics, destructible bridges, and 39/39 deterministic simulation tests."
primaryHref: "/games/obsidian-bastion/"
primaryLabel: "Play Obsidian Bastion Live"
caseHref: "/cases/obsidian-bastion/"
caseLabel: "Inspect architecture & 39-test archive"
ctaKicker: "Play the Game & Inspect the Primary Engineering Archive"
ctaText: "Launch the 116 KB zero-dependency browser build of Obsidian Bastion directly, or inspect the 39 deterministic tests and six harness-hardening commits."
---

If you want to know whether a multi-agent coding harness actually holds up—not on a twenty-line algorithm puzzle, but on real software engineering—give it a game with coupled physics, topology graphs, deterministic simulation, procedural audio, and six hand-crafted levels, and ban every external library.

That was the brief we handed to OpenCorvus running **`openai/gpt-6.2-sol`** on **`builtin/advanced`**:

> **Build *Obsidian Bastion* from scratch in pure TypeScript + Canvas2D + Web Audio with zero runtime dependencies: parabolic gravity ballistics, destructible rock and bridge demolition with live flow-field rerouting, a multi-hop 60 MW power-grid topology, six authored campaigns, three multi-phase bosses, a real-time Map Editor with UTF-8 share codes, bilingual EN/ZH UI, and deterministic simulation tests.**

The ending is something you can click and play right now in a browser tab: a **116 KB** static bundle (`25` source files, `3,509` lines of code) backed by **39 / 39 deterministic tests (2,053 assertions)**.

But the middle of that run was far more valuable than a smooth demo would have been. Under real multi-hour engineering load, *Obsidian Bastion* didn't just test GPT-6.2 Sol—it stress-tested the OpenCorvus Harness until six hidden infrastructure weaknesses cracked right in front of us.

## Act I: When five parallel engineers collide in one workspace

In the first phase, the `builtin/advanced` squad decomposed the specification cleanly: core simulation contracts, ballistic and terrain engines, power-grid topology, Canvas2D rendering, procedural Web Audio synthesis, and campaign design.

Then we opened the live workbench telemetry—and immediately noticed something wrong. Implementation engineers were being spawned repeatedly, some finishing only partway before vanishing, while token consumption climbed much faster than code output.

Digging past the surface UI into SQLite event logs and raw model payloads revealed **four distinct harness defects** hiding behind a single symptom:

1. **Abort cascades across detached background workers**: A single wake-cycle abort on the coordinator was propagating into detached parallel workers, prematurely terminating healthy specialist sessions mid-edit.
2. **Zero Key-Value (KV) prompt-cache reuse**: Dynamic timestamps and shifting blocks near the front of the compaction and orchestrator system prompts—compounded by missing `promptCacheKey` propagation on OpenAI/GPT-6.x requests—were silently invalidating the prefix cache on every turn.
3. **Concurrent directory collisions**: When the orchestrator dispatched multiple write-capable workers simultaneously against the same directory without `managed_worktree` isolation, specialists stepped on each other's intermediate edits and triggered avoidable rework loops.
4. **Coordination bandwidth tax & opaque handoff noise**: Reading full multi-kilobyte worker transcripts back into the orchestrator burned context rapidly, triggered same-source compaction thrashing, and leaked internal handoff disclosures straight into the user-facing chat timeline.

<figure class="story-fig">
  <img src="/media/showcase/case-obsidian-bastion-workbench-en.png" alt="OpenCorvus Obsidian dark workbench showing the GPT-6.2 Sol Obsidian Bastion engineering mission and multi-expert execution trace" />
  <figcaption>The live OpenCorvus workbench during the Obsidian Bastion stress test: inspecting real worker timelines and SQLite session records surfaced the exact root causes behind repeated engineer invocations.</figcaption>
</figure>

## Act II: An honest audit against Claude Code, Codex, and DeepSeek Harness

At that point, patching a single game prompt would have been dishonest engineering. Instead, we paused the showcase and ran a blunt, line-by-line gap audit comparing the OpenCorvus Harness against **Claude Code**, **OpenAI Codex**, and **DeepSeek Harness** across caching, failure recovery, concurrency isolation, context hygiene, extensibility, and sandboxing.

Over the next sprint, we turned every verified finding from that audit into **six consecutive production commits on `main`**—all verified with focused unit tests, full workspace typechecking (`8/8` packages), API route checks, and module topology invariants:

- **Bounded projection & clean user surface (`7ecb29dac`, `32373766a`)**: Stopped same-source compaction thrashing by bounding orchestrator projection references, folded internal compaction handoffs out of the main conversation view, and deduplicated identical build-interval polling events.
- **Worker isolation & KV cache prefix stability (`878744c42`)**: Isolated detached workers from single-wake coordinator aborts and stabilized static system prefixes so long missions stop paying full cold-prefill penalties on every turn.
- **Half-stream resume, worktree guards, compact digests, Hooks & OS Sandbox (`37ac8f778`, `f4c0f2cf6`)**:
  - Sealed half-streamed tool calls durably and enabled transient auto-resume (`allowMidStreamToolContinuation`) instead of failing hard with `ProcessorUnsafeRetryError`.
  - Guarded concurrent write dispatches with `managed_worktree` isolation so parallel implementation specialists never trample a shared checkout.
  - Added compact `mode: "digest" | "reads_only"` to `read_agent_message` and 4-tier priority compaction expansion to slash coordination token overhead.
  - Introduced declarative lifecycle Hooks (`PreToolUse`, `PostToolUse`, `SubagentStop`, `Notification`) and cross-platform Operating System (OS) sandboxing (`opencorvus sandbox check`).
- **Diagnostics, turn rewind, persistent shell env & bidirectional `MEMORY.md` (`43c176afb`, `7aafa95d6`)**:
  - Fixed `promptCacheKey` propagation across OpenAI, Azure, and OpenCorvus providers (including GPT-6.x).
  - Added `opencorvus session context` for live token-budget inspection and `opencorvus session rewind --fork` for turn-level branching and rollback.
  - Unified `Sandbox.assertFileWriteAllowed` across file write/edit/patch tools, added opt-in `persist_env` shell state, and closed bidirectional `.opencorvus/MEMORY.md` workspace memory persistence.

## Act III: Inside the 116 KB game that came out the other side

With the harness hardened and the game architecture unified, *Obsidian Bastion* came together as a tight, tactile strategy game with zero external runtime packages:

- **Real terrain tactics, not painted corridors**: On *Shattered Crossing*, dropping a seismic charge or concentrating mortar shells onto a lava bridge collapses the span and forces the entire enemy wave to recompute its flow field down the surviving choke—straight through an elevated mortar kill zone where high-ground towers gain `+20%` range and craters slow survivors by `25%`.
- **Power as a live vulnerability**: Every turret draws from a visible golden power network starting at `60 MW`. Chaining Relay nodes across chasms or tapping `+40 MW` Geothermal Reactors expands your grid, while Saboteurs and the Iron Colossus actively hunt relays to black out half your front line if you forget redundancy.
- **Six campaigns, three bosses, and a live Map Editor**: Three distinct biomes (*Cinder Basalt*, *Lava Rift*, *Frostfire Fault*) escalate into Level 6 *Obsidian Citadel*, where the *Leviathan* leads a four-vector siege. The built-in Map Editor validates path reachability in real time and serializes custom arenas into compact UTF-8 share codes.

<figure class="story-fig">
  <img src="/media/showcase/case-obsidian-bastion-citadel.png" alt="Level 6 Obsidian Citadel four-vector siege arena with central geothermal nexus and wave telemetry" />
  <figcaption>Level 6 <em>Obsidian Citadel</em>: defending a central geothermal core against a four-vector siege. Every sound effect and adaptive track is synthesized procedurally via Web Audio—total bundle size is 116 KB.</figcaption>
</figure>

Before publishing `/games/obsidian-bastion/` directly onto the OpenCorvus site, we ran all **39 deterministic simulation tests (`2,053` assertions)** across ballistics, terrain demolition, power-grid outages, combat combos, boss phases, UTF-8 map codecs, and seeded replay determinism—plus visible desktop browser QA (`1440×900`) to tighten the Map Editor layout so every control fits with zero viewport clipping.

## What this taught us about building agentic harnesses

Short benchmarks flatter single-turn intelligence. Long, stateful builds—like compiling a peer-reviewed systems paper or engineering a deterministic strategy game from scratch—expose the real engineering layer underneath: abort boundaries, prefix-cache discipline, worktree concurrency, half-stream durability, and honest observability.

Every time OpenCorvus builds something genuinely ambitious, we don't hide the friction behind a highlight reel. We fix the harness, ship the tests, and put the live artifact on the website so you can click it and judge for yourself.

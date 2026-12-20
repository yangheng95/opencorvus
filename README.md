<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/readme-head-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="assets/readme-head-light.svg" />
    <img src="assets/readme-head-light.svg" alt="OpenCorvus — Long-Horizon Multi-Agent Harness" width="360" />
  </picture>
</p>

<h3 align="center">Autonomous engineering and research, verified end to end.</h3>

<p align="center">
  Open-source multi-agent harness for multi-hour work: hand OpenCorvus one full specification, and coordinated expert squads carry it through primary-source investigation, implementation, independent adversarial audit, automatic self-repair, and verified delivery.
</p>

<p align="center">
  <a href="https://github.com/yangheng95/opencorvus/releases"><img alt="Latest release" src="https://img.shields.io/github/v/release/yangheng95/opencorvus?include_prereleases&sort=semver&style=flat-square&label=release&color=111113" /></a>
  <a href="https://github.com/yangheng95/opencorvus/actions/workflows/test.yml"><img alt="CI" src="https://img.shields.io/github/actions/workflow/status/yangheng95/opencorvus/test.yml?branch=main&style=flat-square&label=ci" /></a>
  <a href="https://github.com/yangheng95/opencorvus/actions/workflows/codeql.yml"><img alt="CodeQL" src="https://img.shields.io/github/actions/workflow/status/yangheng95/opencorvus/codeql.yml?branch=main&style=flat-square&label=codeql" /></a>
  <a href="./LICENSE"><img alt="License: MIT" src="https://img.shields.io/github/license/yangheng95/opencorvus?style=flat-square&color=2554e8" /></a>
  <a href="https://bun.sh"><img alt="Runtime: Bun 1.4.3" src="https://img.shields.io/badge/runtime-Bun%201.4.3-111113?style=flat-square&logo=bun&logoColor=white" /></a>
</p>

<p align="center">
  <strong>English</strong> · <a href="./README.zh-CN.md">简体中文</a>
</p>

<p align="center">
  <a href="https://opencorvus.com">Website</a> ·
  <a href="https://opencorvus.com/download/">Download Desktop</a> ·
  <a href="https://opencorvus.com/start/quickstart/">Quickstart</a> ·
  <a href="https://opencorvus.com/market/">122 Expert Squads</a> ·
  <a href="https://opencorvus.com/demos/meridian-quant/">Live Quant Terminal</a> ·
  <a href="https://opencorvus.com/papers/self-authored-paper/">Systems Overview</a> ·
  <a href="https://opencorvus.com/games/obsidian-bastion/">Play Obsidian Bastion</a>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/workbench-v0.2-dark-en.png" />
    <source media="(prefers-color-scheme: light)" srcset="assets/workbench-v0.2-light-en.png" />
    <img src="assets/workbench-v0.2-light-en.png" alt="OpenCorvus v0.2 desktop workbench in gallery-light and obsidian-dark themes" width="960" />
  </picture>
</p>

| `6h 31m` | `94.8%` | `122` | `87` |
| --- | --- | --- | --- |
| **Uninterrupted multi-squad run**<br/>42 sessions · 2,411 turns · 18 lossless compactions · 0 aborts | **KV prompt-cache hit rate**<br/>Measured across 312.06M input tokens (`95.3%` steady-state) | **Signed Expert Squads**<br/>Quant, full-stack engineering, peer review, security audit & shipping | **Native model providers**<br/>MIT & self-hosted across desktop, CLI, and 13 chat channels |

---

## Why OpenCorvus?

Interactive coding copilots excel at five-minute local edits, and raw agent SDKs require you to build your own persistence, context compaction, and review state machines. **OpenCorvus** delivers the turnkey runtime, desktop workbench, and adversarial verification loop for work that spans hours.

| Dimension | Interactive Coding Copilots & CLIs | DIY Multi-Agent SDKs & Frameworks | **OpenCorvus Long-Horizon Harness** |
| --- | --- | --- | --- |
| **Execution horizon** | Minutes per turn; drifts as context fills | You build your own queue, compaction & wakeups | **3–6.5+ hour autonomous runs** at `94.8%` KV cache hit rate |
| **Quality & verification** | Self-graded by the same agent; human catches bugs | You author every role prompt and audit loop | **Independent adversarial audit squads** catch flaws & trigger upstream self-repair |
| **Crash & state recovery** | Lost process drops active workflow context | Persistence and isolation left to app code | **Durable SQLite event ledger** resumes cleanly across restarts; terminal Tasks reopen |
| **Deliverable surface** | Code diffs and terminal output | Library APIs only (no workbench or canvas) | **Runnable web apps, live-formula Excel, editorial PDF/PPTX & traceable claim ledgers** |

---

## Verified Flagship Runs

Every flagship run below was produced from a single written mandate (`MISSION_BRIEF.md` / `GAME_BRIEF.md` / `PAPER_BRIEF.md`) and ships live interactive deliverables alongside full audit telemetry:

### 1. Meridian Systematic — Institutional Cross-Asset Quant Research & Platform Landing
- **Orchestration:** 4 coordinated squads (`Research Studio` → `Advanced` → `Office Delivery` → `Internal Audit`) · **GPT-6.2 Sol**
- **Run telemetry:** **`6h 31m`** across `42` agent sessions, `2,411` turns, and `312.06M` input tokens · **`94.8%` KV cache hit rate** (`95.3%` steady-state) · `18/18` compactions (`0` errors) · `0` aborts
- **Adversarial audit catch:** 4-role `Internal Audit` caught real Combinatorially Purged Cross-Validation (CPCV) split-state leakage (`MR-GOV-01`), automatically triggered upstream commit `d7bc7be` partition isolation, re-verified `16` pytest suites, and issued an honest `DO NOT ALLOCATE` committee verdict
- **Verify live:** [Launch Zero-CDN Quant Terminal](https://opencorvus.com/demos/meridian-quant/) · [Download 15-Slide IC Deck (`.pptx`)](https://opencorvus.com/demos/meridian-quant/deliverables/Meridian-Quant-IC-Deck.pptx) · [Download 628K-Formula Workbook (`.xlsx`)](https://opencorvus.com/demos/meridian-quant/deliverables/Meridian-Quant-Attribution-Model.xlsx) · [Engineering Story](https://opencorvus.com/blog/meridian-quant/) · [Full Telemetry Archive](https://opencorvus.com/cases/meridian-quant/)

![Meridian Systematic Obsidian dark interactive quant backtesting terminal with live factor sliders, equity curves vs four institutional benchmarks, and underwater drawdown panel](packages/web/public/media/showcase/case-meridian-overview-dark-en.png)

### 2. Obsidian Bastion — One-Run Playable Destructible-Terrain Tactical Game
- **Orchestration:** Single uninterrupted `Advanced` Mission · **GPT-6.2 Sol**
- **Run telemetry:** **`3h 28m`** across `20` sessions and `1,357` turns · **`87.2%` KV cache hit rate** · `8` isolated Git worktrees · `0` manual patches · `0` aborts
- **In-run verification & repair:** `46/46` deterministic unit tests (`1,513` assertions) covering gravity-arc ballistics, bridge-demolition flow-field rerouting, multi-hop power grids, and 3 multi-phase bosses, followed by 22-screenshot visible-Chrome UX review & automatic 4-fix polish inside the same run
- **Verify live:** [Play Obsidian Bastion in Browser (`104 KB`)](https://opencorvus.com/games/obsidian-bastion/) · [One-Run Story](https://opencorvus.com/blog/obsidian-bastion/) · [Full Case Archive](https://opencorvus.com/cases/obsidian-bastion/)

![Obsidian Bastion v2 live combat on Shattered Crossing: demolished upper bridge, live flow-field rerouting south, and elevated parabolic mortar arc](packages/web/public/media/showcase/case-obsidian-bastion-combat.png)

### 3. OpenCorvus Interactive Self-Authored Systems Paper (Author → Peer Review → Seal)
- **Orchestration:** Dual-Squad (`Research Studio` ↔ 8-role `Academic Paper Review`) · **GPT-6.2 Sol**
- **Run telemetry:** **`4h 34m`** across 3 stages and `21` sessions anchored to repository `HEAD` (`ae772b1d5af8`: 11 packages, 740K source lines of code, 28,800-outcome compaction study)
- **Peer review & one-pass seal:** 8 specialist reviewers emitted `11` audit files (`0` Critical / `8` Major / `5` Minor); Stage 3 resolved all `13/13` findings in one **`52m 55s`** pass, shipping a synchronized **`6.39 MB` Distill-style interactive web paper** (`9,061` searchable traceable claims) and **19-page TeX Live 2025 PDF** (`0` undefined citations)
- **Verify live:** [Read Interactive Web Paper](https://opencorvus.com/papers/self-authored-paper/) · [Search 9,061-Claim Ledger](https://opencorvus.com/papers/self-authored-paper/#ledger) · [Open 19-Page LaTeX PDF](https://opencorvus.com/papers/self-authored-paper/opencorvus-systems-paper.pdf) · [Engineering Story](https://opencorvus.com/blog/self-authored-paper/)

![Hero view of the 6.39 MB zero-dependency Distill-style interactive web paper with 9,061 clickable traceable claims](packages/web/public/media/showcase/case-self-paper-html-hero-v2.png)

> Each case records a specific run, model, and workspace snapshot rather than a blanket guarantee on unseen prompts. Inspect the linked archives for exact tool counts, diffs, and honest limits.

---

## Core Harness Capabilities

- **Composable Expert Squads:** Choose from `122` signed squads or let Dynamic compose task-local specialists from verified capability envelopes, combining directed acyclic graphs (DAGs), refinement loops, and conditional branches ([scheduling contract](specs/current/architecture/expert-squad-scheduling.md)).
- **Host-Verified Evidence & Adversarial Review:** Typed artifacts carry provenance; host observations stay independent of agent self-reports; fact-checking, code/data integrity, and visible-browser review execute as named stages.
- **Lossless Long-Horizon Continuity:** Prefix-stable prompt construction sustains `94%+` KV cache hit rates while segmented streaming compaction preserves original user message identities and key constraints across hundreds of turns.
- **Native Workbench & Sandboxed Execution:** Tauri + SolidJS desktop workbench with interactive HTML/Spreadsheet/PDF/Presentation/Diagram canvases, dual-lane durable session queue, QuickJS WebAssembly script sandbox, and OS-level `workspace-write` / domain-access policies.

---

## Quick Start

### Option 1 — Desktop Application (macOS, Windows, Linux)

1. [**Download OpenCorvus Desktop**](https://opencorvus.com/download/) for your platform.
2. Connect any of the `87` supported model providers (local keys or self-hosted endpoints).
3. Select a workspace folder, optionally pick an Expert Squad (or leave automatic matching on), and submit your goal with clear acceptance criteria.

### Option 2 — Build & Run from Source

Requires [Bun 1.4.3](https://bun.sh):

```bash
git clone https://github.com/yangheng95/opencorvus.git
cd opencorvus
bun install
bun run --cwd packages/opencorvus build
bun packages/opencorvus/src/index.ts doctor

# Launch the local server & web workbench at http://127.0.0.1:7878/ui/
bun packages/opencorvus/src/index.ts serve
```

[Installation Guide](https://opencorvus.com/start/install/) · [Quickstart Docs](https://opencorvus.com/start/quickstart/) · [Expert Squad Marketplace](https://opencorvus.com/market/)

> Work requires an online runtime and a reachable model provider. Important permissions and external publishing decisions remain yours.

---

## Further Reading

- **Architecture & Mechanisms:** [The Long-Horizon Harness](https://opencorvus.com/blog/long-horizon/) · [Coordinating Multi-Squad Workflows](https://opencorvus.com/blog/squad-composition/) · [User-Accepted Squad Evolution](https://opencorvus.com/blog/squad-evolution/)
- **Benchmarks & Overview:** [AutomationBench Evaluation](https://opencorvus.com/blog/automationbench/) · [Systems Overview](https://opencorvus.com/blog/research/)
- **Operations:** [Deployment & Chat Channel Integrations](https://opencorvus.com/blog/deployment-and-integrations/) · [Choosing & Honest Boundaries](https://opencorvus.com/blog/choosing-and-boundaries/)
- **Community:** [Documentation](https://opencorvus.com/start/quickstart/) · [Contributing](./CONTRIBUTING.md) · [Issues](https://github.com/yangheng95/opencorvus/issues)

## Open-source acknowledgements

OpenCorvus evolved from the [OpenCode](https://github.com/anomalyco/opencode) codebase
and still carries explicitly synchronized OpenCode work in its model provider, GitHub
Copilot, and provider-plugin surfaces. We are grateful to the OpenCode maintainers and
contributors for that foundation.

Major runtime and distribution dependencies include:

- **Runtime and agent core:** [Bun](https://github.com/oven-sh/bun),
  [Vercel AI SDK](https://github.com/vercel/ai),
  [Hono](https://github.com/honojs/hono), and
  [Drizzle ORM](https://github.com/drizzle-team/drizzle-orm).
- **Open interoperability:** the official
  [Model Context Protocol TypeScript SDK](https://github.com/modelcontextprotocol/typescript-sdk),
  [MCP Apps](https://github.com/modelcontextprotocol/ext-apps), and
  [Agent Client Protocol TypeScript SDK](https://github.com/agentclientprotocol/typescript-sdk).
- **Desktop application:** [Tauri](https://github.com/tauri-apps/tauri),
  [SolidJS](https://github.com/solidjs/solid), and
  [Kobalte](https://github.com/kobaltedev/kobalte).
- **Execution and evidence:** [Playwright](https://github.com/microsoft/playwright),
  [CUA](https://github.com/trycua/cua), and
  [OfficeCLI](https://github.com/iOfficeAI/OfficeCLI).
- **Packaged command-line runtime:** [Node.js](https://github.com/nodejs/node) and
  [ripgrep](https://github.com/BurntSushi/ripgrep).
- **Interactive workbench:** [CodeMirror](https://github.com/codemirror/dev),
  [xterm.js](https://github.com/xtermjs/xterm.js),
  [Mermaid](https://github.com/mermaid-js/mermaid),
  [MapLibre GL JS](https://github.com/maplibre/maplibre-gl-js),
  [PDF.js](https://github.com/mozilla/pdf.js),
  [Reveal.js](https://github.com/hakimel/reveal.js),
  [Vega-Lite](https://github.com/vega/vega-lite),
  [Cytoscape.js](https://github.com/cytoscape/cytoscape.js), and
  [Univer](https://github.com/dream-num/univer).
- **Built-in capability sources:** the bundled design and interview Skills adapt ideas
  and protocols from [Taste Skill](https://github.com/Leonxlnx/taste-skill) and
  [Matt Pocock's Skills](https://github.com/mattpocock/skills). Their provenance and
  license files remain with the adapted Skills.
- **Documentation:** [Astro](https://github.com/withastro/astro) and
  [Starlight](https://github.com/withastro/starlight).

The repository manifests and [`THIRD_PARTY_NOTICES.md`](./THIRD_PARTY_NOTICES.md)
contain the complete dependency and notice records. Each upstream project keeps its own
license and trademarks.

## License

[MIT](./LICENSE)

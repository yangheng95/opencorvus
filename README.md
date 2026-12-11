<p align="center">
  <img src="assets/readme-head.png" alt="OpenCorvus" width="440" />
</p>

<h3 align="center">The open-source harness for long-horizon agent work</h3>

<p align="center">
  <strong>One run, everything resolved: expert squads take complex specifications from research and implementation through independent review, self-repair, and verified delivery.</strong>
</p>

<p align="center">
  <a href="https://github.com/yangheng95/opencorvus/releases"><img alt="Latest release" src="https://img.shields.io/github/v/release/yangheng95/opencorvus?include_prereleases&sort=semver&style=for-the-badge&label=release&color=2946d3" /></a>
  <a href="./LICENSE"><img alt="License" src="https://img.shields.io/github/license/yangheng95/opencorvus?style=for-the-badge&color=2946d3" /></a>
  <img alt="Project status: beta" src="https://img.shields.io/badge/status-beta-e04b22?style=for-the-badge" />
  <a href="https://github.com/yangheng95/opencorvus/actions/workflows/typecheck.yml"><img alt="Typecheck" src="https://img.shields.io/github/actions/workflow/status/yangheng95/opencorvus/typecheck.yml?branch=main&style=for-the-badge&label=typecheck" /></a>
  <a href="https://github.com/yangheng95/opencorvus/actions/workflows/codeql.yml"><img alt="CodeQL" src="https://img.shields.io/github/actions/workflow/status/yangheng95/opencorvus/codeql.yml?branch=main&style=for-the-badge&label=codeql" /></a>
</p>

<p align="center">
  <a href="https://opencorvus.com"><img alt="Documentation" src="https://img.shields.io/badge/docs-opencorvus.com-111310?style=for-the-badge&logo=readthedocs&logoColor=white" /></a>
  <a href="https://bun.sh"><img alt="Runtime: Bun" src="https://img.shields.io/badge/runtime-Bun%201.3-111310?style=for-the-badge&logo=bun&logoColor=white" /></a>
  <img alt="87 model providers" src="https://img.shields.io/badge/model%20providers-87-2946d3?style=for-the-badge" />
  <a href="https://opencorvus.com/market/"><img alt="Explore expert squads" src="https://img.shields.io/badge/expert%20squads-explore-2946d3?style=for-the-badge" /></a>
  <img alt="13 chat channels" src="https://img.shields.io/badge/chat%20channels-13-2946d3?style=for-the-badge" />
</p>

<p align="center">
  <strong>English</strong> | <a href="./README.zh-CN.md">简体中文</a>
</p>

<p align="center">
  <a href="https://opencorvus.com">Website</a> ·
  <a href="https://opencorvus.com/demos/meridian-quant/">Live Quant Terminal</a> ·
  <a href="https://opencorvus.com/papers/self-authored-paper/">Systems Paper (HTML)</a> ·
  <a href="https://opencorvus.com/games/obsidian-bastion/">Play Obsidian Bastion</a> ·
  <a href="https://opencorvus.com/blog/meridian-quant/">Quant Landing Story</a> ·
  <a href="https://opencorvus.com/blog/self-authored-paper/">Paper Story</a> ·
  <a href="https://opencorvus.com/blog/obsidian-bastion/">Game &amp; Harness Story</a> ·
  <a href="https://opencorvus.com/start/quickstart/">Quickstart</a> ·
  <a href="https://opencorvus.com/download/">Download</a>
</p>

---

OpenCorvus is an open-source harness for long, complex agent tasks. It brings models, tools, context and expert-squad coordination into one runtime.

- **Carry work forward:** research, implementation and independent review connect through clear responsibilities.
- **Retain progress:** task state and context support continued work and recovery after interruption.
- **Check the result:** tool calls, artifacts, interactive charts and review diffs stay in the work record.

<p align="center">
  <img src="packages/web/public/media/showcase/case-long-horizon-mission-dark-en.png" alt="OpenCorvus minimalist desktop workbench showing a completed 5-hour multi-expert Research Studio Mission with 150 deliverables and 91 file changes" width="960" />
</p>

## Task gallery

[Explore live desktop workbench captures, task inputs, models and coordination graphs](https://opencorvus.com/#gallery):

| Case | Mode & Model | Verified outcome & evidence |
| --- | --- | --- |
| **Meridian Systematic: End-to-End Institutional Quant Research & Platform Landing** | Multi-Squad (`Research Studio` + `Advanced` + `Office Delivery` + `Internal Audit`) · **GPT-6.2 Sol** | **6h 31m across 42 sessions, 2,411 turns, and 312.06M input tokens**: **`94.8%` overall KV cache hit rate** (`95.3%` steady-state), **`18/18` compactions (`0` errors)**, **`132` background `process` polls (`0` false kills)**, **`36/54` one-step capability auto-reveals**, **`0` aborts**. Bridges five buy-side departments from one mandate: 14 Yahoo ETFs + 4 FRED series (`2,513` XNYS sessions), anti-overfitting Python engine (`16` pytest suites / `17` subtests), **`449 KB` zero-CDN live quant terminal** (`1.78e-15` Python–TS parity, `4.94 ms` median replay), **`12.34 MB` 7-sheet Excel (`628,442` live formulas)**, **15-slide editable IC PPTX** (`1,400` points at `1e-12`, honest `DO NOT ALLOCATE` verdict), and a **27 KB 4-role adversarial audit** that caught real CPCV split-state leakage (`MR-GOV-01`) and triggered upstream partition isolation (`d7bc7be`). [Launch Live Terminal](https://opencorvus.com/demos/meridian-quant/) · [IC Deck (.pptx)](https://opencorvus.com/demos/meridian-quant/deliverables/Meridian-Quant-IC-Deck.pptx) · [628K-Formula Excel (.xlsx)](https://opencorvus.com/demos/meridian-quant/deliverables/Meridian-Quant-Attribution-Model.xlsx) · [Engineering Story](https://opencorvus.com/blog/meridian-quant/) · [Full Archive](https://opencorvus.com/cases/meridian-quant/) |
| **Obsidian Bastion: One-Run Playable Destructible-Terrain Game** | `Advanced` Single-Run Mission · **GPT-6.2 Sol** | **Single uninterrupted 3h 28m run** (`20` sessions, `1,357` turns, **`0` errors**, **`0` `MessageAbortedError`**, **`87.2%` KV cache**, `8` isolated Git worktrees): zero manual patching from one `GAME_BRIEF.md` to a **`104 KB`** zero-dependency TypeScript + Canvas2D + Web Audio playable game (`19` files, `3,331` LOC), **`46/46` independent deterministic tests (`1,513` assertions)**, and an in-run visible-Chrome review & 4-fix repair pass (`22` captures). [Play Live (104 KB)](https://opencorvus.com/games/obsidian-bastion/) · [One-Run Story](https://opencorvus.com/blog/obsidian-bastion/) · [Full Case Archive](https://opencorvus.com/cases/obsidian-bastion/) |
| **OpenCorvus Interactive Self-Authored Systems Paper** | Dual-Squad (`Research Studio` + 8-role `Academic Paper Review`) · **GPT-6.2 Sol** | One `PAPER_BRIEF.md` driving a full research-to-publication loop anchored to `HEAD` (`ae772b1d5af8`): **`6.39 MB` Distill-style interactive web paper** with clickable inline `C01..CN` chips and an offline searchable **`9,061`-claim ledger**, synchronized **19-page TeX Live 2025 PDF** (13,703 words, 0 undefined citations), 5 vector figures, independent 8-role peer review (**11 audit files**, `0` Critical / `8` Major / `5` Minor), and a single **52m 55s** Stage 3 run resolving all **13/13 findings** (**42 deliverables**). [Read Interactive Paper](https://opencorvus.com/papers/self-authored-paper/) · [Search 9,061 Claims](https://opencorvus.com/papers/self-authored-paper/#ledger) · [Open 19-Page PDF](https://opencorvus.com/papers/self-authored-paper/opencorvus-systems-paper.pdf) · [Engineering Story](https://opencorvus.com/blog/self-authored-paper/) |

![Meridian Systematic Obsidian dark interactive quant backtesting terminal with live factor sliders, equity curves vs four institutional benchmarks, and underwater drawdown panel](packages/web/public/media/showcase/case-meridian-overview-dark-en.png)

![Obsidian Bastion v2 live combat on Shattered Crossing: demolished upper bridge, live flow-field rerouting south, and elevated parabolic mortar arc](packages/web/public/media/showcase/case-obsidian-bastion-combat.png)

![Hero view of the 6.39 MB zero-dependency Distill-style interactive web paper with 9,061 clickable traceable claims](packages/web/public/media/showcase/case-self-paper-html-hero-v2.png)

> Each case records a specific run, model, and workspace snapshot rather than a guarantee on unseen prompts. See the linked evidence pages for exact tool counts, diffs, and honest limits.

## Quick Start

[Download the desktop app](https://opencorvus.com/download/) → configure a reachable model → choose a project and optionally a squad → submit a goal and acceptance criteria.

Without an explicit Squad selection, the creator searches installed Squads first and checks promising candidates. A very well matched Squad is used directly; otherwise Dynamic composes Task-local experts from real capability envelopes. Manually selected Squads retain their identities and capabilities. Scheduling can combine DAGs, local refinement loops and conditional branches; package workflows are optional guidance. [SDK and scheduling contract](specs/current/architecture/expert-squad-scheduling.md).

Or start from source:

```bash
git clone https://github.com/yangheng95/opencorvus.git
cd opencorvus
bun install
bun run --cwd packages/opencorvus build
bun packages/opencorvus/src/index.ts doctor
```

[Installation guide](https://opencorvus.com/start/install/) · [Expert Squads](https://opencorvus.com/market/)

Work requires an online runtime and reachable model provider. Results depend on the task, model and available evidence. Important permissions and publishing decisions remain yours.

## Further reading

The detailed material is now organized in the [blog](https://opencorvus.com/blog/):

- [Cases: coordinating expert squads](https://opencorvus.com/blog/squad-composition/)
- [Mechanisms: the long-horizon harness](https://opencorvus.com/blog/long-horizon/) · [Squad revisions](https://opencorvus.com/blog/squad-evolution/)
- [Research: AutomationBench](https://opencorvus.com/blog/automationbench/) · [The paper](https://opencorvus.com/blog/research/)
- [Practice: deployment and integrations](https://opencorvus.com/blog/deployment-and-integrations/) · [Choosing and boundaries](https://opencorvus.com/blog/choosing-and-boundaries/)

[Documentation](https://opencorvus.com/start/quickstart/) · [Contributing](./CONTRIBUTING.md) · [Issues](https://github.com/yangheng95/opencorvus/issues)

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

<p align="center">
  <img src="assets/readme-head.png" alt="OpenCorvus" width="440" />
</p>

<h3 align="center">The open-source harness for long-horizon agent work</h3>

<p align="center">
  <strong>Expert squads carry long, complex tasks forward, retain progress, and produce results you can check.</strong>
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
  <a href="https://opencorvus.com/papers/self-authored-paper/">Systems Paper (HTML)</a> ·
  <a href="https://opencorvus.com/papers/self-authored-paper/opencorvus-systems-paper.pdf">Paper PDF (19 pp.)</a> ·
  <a href="https://opencorvus.com/blog/self-authored-paper/">Paper Story Blog</a> ·
  <a href="https://opencorvus.com/start/quickstart/">Quickstart</a> ·
  <a href="https://opencorvus.com/download/">Download</a> ·
  <a href="https://opencorvus.com/market/">Expert Squads</a>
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
| **OpenCorvus Self-Authored Systems Paper (Write → Peer Review → v2)** | Dual-Squad (`Research Studio` + 8-role `Academic Paper Review`) · **GPT-6.2 Sol** | **4h 34m** three-stage pipeline across 21 agent sessions anchored to `HEAD` (`ae772b1d5af8`): real **TeX Live 2025 compiled 19-page editorial two-column PDF** (Libertinus + Inconsolata, 13,703 words, 0 undefined citations), **6.39 MB Distill-style interactive HTML paper**, 5 publication-grade vector figures, independent 8-role peer review (**11 audit files**, `0` Critical / `8` Major / `5` Minor), and **13/13 findings resolved** in Camera-Ready v2 with point-by-point author response (**42 deliverables**). [Read Interactive Paper](https://opencorvus.com/papers/self-authored-paper/) · [Open 19-Page PDF](https://opencorvus.com/papers/self-authored-paper/opencorvus-systems-paper.pdf) · [Engineering Story](https://opencorvus.com/blog/self-authored-paper/) · [3-Stage Archive](https://opencorvus.com/cases/self-authored-paper/) |
| **5-Hour Context Compaction Study (v1 → v2 Reopen)** | `Research Studio` Mission · **GPT-6.1 Sol** | **5h 08m** continuous multi-expert run (`planner`, `analyst`, `fact-checker`, `writer`, `orchestrator` · 29 occurrences · 140 artifacts · 150 deliverables): **28,800 evaluated outcomes** across 5 seeds, zero-error independent fact-check (`max CI error 9.09e-13`), real repair loop, terminal `v1 → v2` reopen preserving all 82 v1 files, and a **962.6 KB** standalone HTML report with 12 bespoke SVG figures. [Inspect full 5-hour evidence](https://opencorvus.com/cases/long-horizon-research/) |
| **Pulse Studio Web App** | `Code · Chat` · **GPT-6.1 Sol** | Built 4 zero-dependency files (`index.html`, `styles.css`, `app.js`, `server.mjs`), verified 12 filter states and desktop/mobile rendering via built-in browser tools, repaired a mobile overflow, and left reviewable diffs. [Inspect delivery & screenshots](https://opencorvus.com/cases/webapp-browser-preview/) |
| **Q4 Revenue Audit & Interactive Chart** | `Work · Chat` · **GPT-6.1 Sol** | Audited 4 regional CSVs (`13` raw records) against written rules, cross-checked `$402,350.00` net revenue independently with zero discrepancy, and published an interactive chart artifact while keeping sources read-only. [Inspect audit & evidence](https://opencorvus.com/cases/revenue-audit/) |
| **Ledger Bug Fix & Independent Review** | `Code · Mission` (`base` squad) · **GPT-6.1 Sol** | Fixed negative cent allocation and idempotent reversal defects (`+68 / −6` lines), expanded tests to `9/9` passing (`2,075` assertions), and ran independent review across `14,014` edge cases. [Inspect diff & review](https://opencorvus.com/cases/mission-code-review/) |
| **CUDA Training, Live Site & Paper** | Long-horizon Mission · **GPT-5.6 Sol** | Multi-squad research engineering run with CUDA experiments, figures, ACL-style paper and public repository. [Inspect public artifacts](https://github.com/yangheng95/deberta-v3-absa-public-evidence/tree/ee54b400efac03ed665d86c45653dc4239b4c285) |
| **Browser Tank-Battle Game** | Multi-round Mission · **DeepSeek V4 Flash** | 19 acceptance requirements, source data for 35 stages, and two repair rounds (scoring and data replacement). [Read the evidence](https://opencorvus.com/cases/tank-battle/) |

![Two-page spread of the 19-page editorial two-column LaTeX PDF self-authored, independently peer-reviewed, and revised by OpenCorvus on GPT-6.2 Sol](packages/web/public/media/showcase/case-self-paper-pdf-spread-v2.png)

![Three-panel 150-turn failure-mode 95% bootstrap CI figure generated and independently verified by OpenCorvus Research Studio](packages/web/public/media/showcase/case-long-horizon-report-failures.png)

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

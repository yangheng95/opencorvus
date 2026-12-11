---
title: "94.8% KV Cache Across 312 Million Tokens: How One Institutional Quant Mandate Exposed Four Harness Bugs—and Then Audited Its Own Math"
description: "When our first institutional quant landing run stalled at 67% KV cache and hit three runtime defects, we aborted it, root-fixed all four harness bugs, and re-ran Meridian Systematic cleanly: 6h 31m, 42 sessions, 2,411 turns, 94.8% KV cache, 18/18 compactions, 132 background polls with zero false kills—and an independent audit squad that caught real CPCV split-state leakage and told the Investment Committee 'Do Not Allocate'."
locale: "root"
key: "meridian-quant"
category: "cases"
order: 0
eyebrow: "Engineering · Institutional Project Landing"
publishedAt: "December 11, 2026"
readingTime: "11 min read"
featured: true
editorial: true
heroImage: "/media/showcase/case-meridian-overview-dark-en.png"
heroAlt: "Meridian Systematic Obsidian dark interactive quant research terminal showing live factor controls, hover crosshair over 2,196 scored sessions, equity curves vs four institutional benchmarks, and underwater drawdown panel"
heroCaption: "Shipped from one institutional mandate across four expert squads: a 449 KB zero-CDN interactive backtesting terminal (1.78e-15 Python–TypeScript parity, 4.94 ms median replay) backed by 628,442 live Excel formulas, a 15-slide Investment Committee deck, and a 27 KB adversarial risk audit."
primaryHref: "/demos/meridian-quant/"
primaryLabel: "Launch Live Quant Terminal (Zero CDN)"
caseHref: "/cases/meridian-quant/"
caseLabel: "Inspect 6.5h telemetry & 5-deliverable archive"
ctaKicker: "Test the Live Quant Terminal & Download All Institutional Deliverables"
ctaText: "Adjust factor weights, bps transaction costs, and execution lags directly in your browser—or download the 628,442-formula Excel workbook, 15-slide Investment Committee PPTX, and 27 KB independent adversarial risk audit."
---

Writing a sorting script or scaffolding a landing page is no longer an interesting test for an autonomous agent harness. In real buy-side quantitative finance, the pain isn't generating code—it's **landing one coherent institutional project across five departments that rarely speak the same language**:

1. **Market Data Engineering**: freezing verifiable public Exchange-Traded Fund (ETF) and Federal Reserve Economic Data (FRED) histories with strict trading-calendar causality;
2. **Quantitative Research**: building an anti-overfitting backtesting engine (Deflated Sharpe Ratio, Probability of Backtest Overfitting, Combinatorial Purged Cross-Validation, Walk-Forward Out-of-Sample, cost sweeps, and zero-drift lookahead perturbation tests);
3. **Interactive Analytics**: shipping a zero-CDN browser backtesting terminal whose TypeScript simulation reconciles to the canonical Python engine to machine precision;
4. **Investment Committee Delivery**: producing a live-formula Excel attribution workbook and an editable Investment Committee (IC) PowerPoint deck whose numbers never contradict each other;
5. **Independent Adversarial Risk Audit**: letting a separate audit squad try to break the methodology, formulas, and disclosures before anyone sees a green checkmark.

That was the exact mandate (`MISSION_BRIEF.md`) we handed OpenCorvus on **`openai/gpt-6.2-sol`**. What followed turned into our most revealing stress test yet—split into three acts: **letting v1 expose four deep harness bugs, fixing every root cause cleanly, and watching v2 sustain `94.8%` Key-Value (KV) prompt-cache hit rate across `312 million` tokens while catching a real quantitative methodology bug in its own backtest.**

## Act I: Why we aborted v1 in daylight

Midway through our first Meridian run (`541` turns across `19` sessions), the telemetry dashboard told an uncomfortable truth: **overall KV prompt-cache hit rate was stuck at `67.4%`**, burning `23.43M` uncached input tokens out of `71.94M`. Worse, SQLite logs revealed **four compounding harness bugs** hiding in plain sight:

1. **The hidden KV cache prefix fork**: Comparing all `19` live sessions on the exact same model and server gave us an unmistakable A/B split. The `3` sessions without a trailing `<session-state>` block hit **`92.6%–97.3%` KV cache** with monotonically rising `cache_read`. The `16` sessions carrying `<session-state>` collapsed to **`31.5%–67.7%`**, with `cache_read` frozen at the previous `USER` message boundary for 30–70 consecutive tool turns. The root cause was architectural: `sessionStateContext()` stuffed `Project MEMORY.MD` and static memory instructions into a volatile `"session-state"` label that `relocateVolatileSystemToTail()` moved to the end of the prompt on every turn—turning every append-only tool step into a prefix fork on OpenAI Responses API!
2. **False-positive `process` polling doom-loop kills**: While `research-studio-analyst` waited for a long-running Python backtest, calling `process({ action: "output", wait_ms: 1000 })` seven times in seven seconds tripped the generic 6-repeat doom-loop detector, which killed healthy work with the false claim *"The result will not change."*
3. **5/5 `RetainCompactionUserText` failures**: Every single long-context compaction failed with `CompactionUserTextIntegrityError` because the model legitimately selected 2–5 non-overlapping excerpts from the same long user `Part`, while the validator rejected any repeated `part_id`.
4. **Capability discovery & authorization friction**: Roles given `bash` (`fact-check`, `frontend-research`, `orchestrator`) lacked companion `process`; `capability_search` forced a clunky two-step manual `exact_refs` copy-paste just to reveal browser tools; and `Full access` still left compatible local Skills and non-auth Model Context Protocol (MCP) servers unbound (`installed_unbound`).

Instead of limping to a messy demo, we aborted v1 and fixed all four root causes properly:

- **Session-frozen memory in `system[0]`**: Moved session-scoped `Project MEMORY.MD` (`MemoryInjection.sessionPromptSection()`, refreshed cleanly on new sessions and post-compaction) and immutable `sideChatSystem` into leading `system[0]`, leaving `"session-state"` strictly for volatile `TaskPlan` updates. In an immediate live A/B test on `openai/gpt-6.2-sol` with a full `6,557`-char `Project MEMORY.MD`, steady-state Turn 2+ KV cache hit rate jumped from `31%–67%` to **`98.6%`**.
- **Live-process-aware polling tolerance**: Recognized actively running `BackgroundProcessRegistry` jobs with a dedicated threshold (`30`) and long-poll `wait_ms` guidance, while preserving strict threshold `6` for exited or missing processes.
- **Per-part non-overlapping UTF-16 range validation**: Replaced single-excerpt-per-part rejection with strict interval overlap checks and ascending offset replay in `compaction-user-text.ts`.
- **One-step `auto_reveal` & `Full access` auto-grant**: Paired `process` with `bash`, enabled default one-step activation of up to 5 matched visible authorized extension leaves in `capability_search` (preserving `auto_reveal: false` for metadata-only browsing), auto-granted compatible non-denied local Skills and non-auth MCP servers under `Full access` (strictly keeping OAuth and read-only audit fences intact), and enabled autonomous cross-squad format routing in `mission-core.txt`.

## Act II: Re-running Meridian Systematic v2 across 312 million tokens

With all 13 focused test suites passing and the fixed harness running live on port `14989`, we seeded a clean repository (`meridian-quant-v2`) with `MISSION_BRIEF.md` and let OpenCorvus run autonomously across four expert squads.

<figure class="story-fig">
  <img src="/media/showcase/case-meridian-workbench-en.png" alt="OpenCorvus Corvus Satin workbench displaying the 8-task meridian-quant-v2 multi-squad tree and live Cache hit 96% telemetry" />
  <figcaption>Inside the upgraded Corvus Satin workbench (<code>openai/gpt-6.2-sol</code>): eight coordinated cross-squad tasks on the left, live independent audit verification in the center, and <code>Cache hit 96%</code> across 7.1M tokens in the status rail.</figcaption>
</figure>

The before-and-after contrast on the exact same institutional workload wasn't subtle:

| Harness Metric | Meridian v1 (Pre-Fix) | Meridian v2 (Post-Fix) |
| --- | --- | --- |
| **Scale** | `541` turns · `71.94M` input tokens | **`2,411` turns · `312.06M` input tokens · `42` sessions · `6h 31m`** |
| **Overall KV Cache Hit Rate** | `67.4%` (`23.43M` uncached burned) | **`94.8%`** (**`95.3%` steady-state Turn 2+**) |
| **`RetainCompactionUserText`** | `0 / 5` (`100%` error rate) | **`18 / 18` (`0` errors)** |
| **Background `process` Polls** | Killed by false doom-loop at 7s | **`132` polls (`0` false kills)** |
| **Capability Discovery** | 4–9 manual two-step searches | **`36 / 54` one-step `auto_reveal` activations** |
| **Autonomous Routing & Recovery** | Blocked on squad remit mismatches | **Auto-rerouted Python engine to `advanced` in 1 turn; pivoted PPTX cleanly to `python-pptx` when `officecli.exe` failed digest check** |

Look at what happened along the way without a single hand-holding prompt:

- **Stage 1 (`research-studio`)** froze `14` Yahoo Finance ETF histories (`2016-12-12`–`2026-12-10`, `2,513` `XNYS` sessions, `35,182` bars) and `4` FRED series with strict two-session macro lag and zero backfill—verified by two byte-identical offline rebuilds (`5,720,573` bytes).
- **Stage 2 (`advanced`)** landed the canonical `MA-SysFactor` Python engine (`quant/engine.py`, `quant/validation.py`, `quant/run_research.py`, `quant/test_research.py`) after `Research Studio` honestly declined reusable software engineering in Turn 1 and the Mission Coordinator rerouted automatically.
- **Stage 3 (three-way parallel)** simultaneously delivered:
  - A **`449 KB` zero-CDN interactive terminal** (`/demos/meridian-quant/`) matching Python daily NAV across 5 presets × 2,513 dates to **`1.776e-15`** (`11 / 11` Bun tests, `23,641` assertions, **`4.94 ms` median replay**);
  - A **`12.34 MB` 7-sheet live-formula Excel workbook** (`628,442` formulas, `0` errors, live Excel 16.0 COM `4 → 14 → 4 bps` sensitivity matched to **`3e-16`**);
  - A **15-slide editable Investment Committee PPTX** (`12` native tables, `6` native embedded charts, `1,400` points reconciled at `1e-12`).

<figure class="story-fig">
  <img src="/media/showcase/case-meridian-ic-cover.png" alt="Meridian Systematic Investment Committee Slide 1 cover: Lower drawdowns. Weaker net returns. DECISION / DO NOT ALLOCATE" />
  <figcaption>Slide 1 of the editable 15-slide Investment Committee deck: no synthetic alpha, no flattering date slices—just the real institutional verdict: <strong>DECISION / DO NOT ALLOCATE</strong>.</figcaption>
</figure>

## Act III: When the independent audit squad broke its own backtest—and fixed it

The moment that separates a toy demo from institutional engineering arrived in **Stage 4 (`internal-audit-control-assurance`)**. Four specialist auditors launched in parallel to stress-test every file, formula, and governance claim across all five deliverables.

Instead of rubber-stamping the already-passing 16 future-price perturbation checks (`max_abs_diff = 0.0`), the operating-effectiveness auditor attacked `quant/validation.py`'s Combinatorial Purged Cross-Validation (CPCV) loop directly. Perturbing **one held-out test date (`2020-12-08 SPY close × 1.5`)** inside `cpcv_01`, it confirmed raw ETF returns on all `1,371` training rows stayed untouched—yet **90 subsequent training net returns shifted** (moving training Sharpe `0.1275 → 0.1100`) because replaying continuously before slicing carried portfolio and volatility state across the 5-row purge gap (`MR-GOV-01`).

<figure class="story-fig">
  <img src="/media/showcase/case-meridian-governance-en.png" alt="Meridian Systematic Overfitting Governance view displaying post-audit bilingual 60/40 comparison banner, DSR 61.30%, PSR 63.72%, PBO 15.00%, and Walk-Forward table" />
  <figcaption>The post-remediation Overfitting Governance view inside <code>/demos/meridian-quant/</code>: explicitly discloses DSR 61.30%, PBO 15.00%, negative holdout Sharpe (-1.54), and lower net return/Sharpe vs. 60/40 even at zero modeled fees.</figcaption>
</figure>

The Mission Coordinator did not bury the finding. It automatically reopened **all three upstream teams in parallel**:

1. **Python Research (`d7bc7be` + `7a47ef3`)** rebuilt combinatorial validation with **partition-local contiguous episode isolation** (`partition_local_contiguous_episodes_v1`) and re-ran all `16` pytest tests and `17` subtests cleanly—proving that even though `121` of `180` combinatorial ranks and `9` split winners shifted, **PBO held at `15.00%` (`3 / 20`)**.
2. **Excel Attribution (`3b79006` + `c24fbcd`)** added standalone security-borrow and fixed-universe survivorship disclosures (`OFF-F01`) while preserving zero formula errors across all `628,442` formulas.
3. **Interactive Terminal (`bceb61a` + `2a7a085`)** added the exact bilingual Governance trade-off banner (`IA-WT-TERM-06`) and re-verified EN/ZH Chrome captures.

And across every single deliverable—the terminal, the 628,442-formula workbook, the 15-slide IC deck, and the 27 KB audit report—OpenCorvus delivered the conclusion real buy-side committees actually pay for: **MA 1.0× cut max drawdown nearly in half (`-11.43%` vs. `-21.29%` for 60/40), but gave up `5.40 pp` of net CAGR (`3.13%` vs. `8.53%`), trailed 60/40 even at `0 bps` trading cost, and failed to clear confirmatory DSR/holdout thresholds. Decision: DO NOT ALLOCATE.**

<figure class="story-fig">
  <img src="/media/showcase/case-meridian-ic-cost.png" alt="Investment Committee Slide 6 showing 0 to 50 bps matched cost sweep proving both presets trail 60/40 by 5.34 to 5.95 pp even at zero trading fees" />
  <figcaption>Slide 6 (<code>Zero trading cost does not close the gap</code>): matched 0–50 bps repricing proves that trailing 60/40 is a structural return/drawdown trade-off, not a transaction-fee artifact.</figcaption>
</figure>

## What you can inspect right now

Everything produced by this run is live and downloadable with zero synthetic numbers:

- **Interactive Terminal**: open [`/demos/meridian-quant/`](/demos/meridian-quant/) to drag factor weights, switch `0–50 bps` costs or `T+1`/`T+2` lags, toggle English/Chinese and Obsidian/Light, inspect all five tabs, and export active CSV/JSON ledgers.
- **Institutional Deliverables**: download [Meridian-Quant-Attribution-Model.xlsx](/demos/meridian-quant/deliverables/Meridian-Quant-Attribution-Model.xlsx) (`628,442` live formulas), [Meridian-Quant-IC-Deck.pptx](/demos/meridian-quant/deliverables/Meridian-Quant-IC-Deck.pptx) (`15` editable slides), and [independent-risk-audit.md](/demos/meridian-quant/deliverables/independent-risk-audit.md) (`27 KB` adversarial audit, including every open verification limit).

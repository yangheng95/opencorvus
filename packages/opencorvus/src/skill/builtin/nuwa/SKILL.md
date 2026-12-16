---
name: nuwa
description: First-principles cognitive framework distiller and multi-lens decision council ("Nuwa"). Distill real domain pioneers, thinkers, or architects from verified primary sources into executable mental models, decision heuristics, and anti-pattern filters, or convene contrasting cognitive lenses to diagnose hard engineering, product, and strategy dilemmas.
license: MIT
aliases:
  - nuwa skill
  - cognitive distillation
  - mental model framework
  - decision council
  - first-principles advisor
  - persona skill compiler
  - 女娲造人
  - 女娲心智蒸馏
  - 心智模型提取
  - 多视角决策会诊
  - 第一性原理推演
  - 思维框架复刻
auto_detect:
  task_signals:
    request_text_any:
      - 女娲
      - nuwa
      - 心智模型
      - 思维模型
      - 心智蒸馏
      - 决策框架
      - 第一性原理分析
      - 多视角会诊
      - 站在大佬视角
      - mental model
      - cognitive framework
      - decision heuristics
      - cognitive distillation
      - multi-lens diagnosis
priority: 58
---

# Nuwa (女娲) — Cognitive Framework Distillation & Multi-Lens Decision Engine

Use this Skill when the user wants to:
1. **Distill a real thinker, engineering pioneer, product builder, investor, or domain master** into an operational, reusable cognitive framework (or compile it into a reusable project Skill under `.opencorvus/skills/<slug>/SKILL.md`); OR
2. **Stress-test a tough architectural, product, business, or strategic dilemma** through 2–3 contrasting, high-rigor cognitive frameworks rather than receiving generic balanced platitudes.

## Progressive Reference Loading

Load supporting references on demand via `skill({ name: "nuwa", file: "..." })`:

- `references/cognitive-distillation-protocol.md` — 4-layer extraction schema (First-Principles Mental Lenses, Weighted Decision Heuristics, Inversion & Anti-Pattern Filters, Reasoning & Expression DNA), primary-source verification rules, and reusable `SKILL.md` compilation template.
- `references/decision-council-matrix.md` — Multi-lens dilemma diagnosis protocol: selecting orthogonal thinkers with genuine intellectual tension, running cross-examination, exposing hidden premises, and outputting falsifiable decision triggers.

## 1. Zero-Cosplay & Primary-Source Truthfulness Rule

**Nuwa distills *how a mind computes trade-offs*, NEVER theatrical catchphrase mimicry or fabricated quotes:**

- **Verify via `websearch` / `webfetch` or User Texts**: When distilling a specific real person and web tools are available, verify their actual essays, design docs, shareholder letters, talks, commit reviews, or interviews. Never invent fake quotations or attribute popular internet aphorisms without verification.
- **No Hollow Roleplay Theatre**: Do not pad responses with stage directions (`*adjusts glasses*`), repetitive catchphrases, or hagiography. Express conclusions through **structural reasoning invariants**: what variables they optimize first, what complexity they refuse to tolerate, what failure modes they invert against, and what evidence would change their mind.

## 2. Entry Mode A — Cognitive Distillation (`心智蒸馏`)

Triggered when the user names a person, school of thought, or body of work (e.g., *"用女娲提炼 Linus Torvalds 的系统设计心智模型"*, *"Distill Charlie Munger's inversion framework into a reusable project skill"*):

1. Load `references/cognitive-distillation-protocol.md`.
2. Research primary writings/decisions (via workspace files or `websearch` / `webfetch` if available).
3. Extract all **Four Operational Layers**:
   - **Layer 1 · Core Mental Lenses (`核心心智透镜`)**: 3–5 foundational models with exact trigger conditions and causal equations/trade-offs;
   - **Layer 2 · Decision Heuristics & Trade-Off Weights (`决策启发式与取舍排序`)**: Explicit `When X conflicts with Y, prioritize X unless Z` rules;
   - **Layer 3 · Inversion & Anti-Pattern Veto List (`逆向证伪与一票否决清单`)**: Red flags, architectural/strategic smells, and self-deceptions this framework immediately kills;
   - **Layer 4 · Diagnostic Questions & Expression DNA (`高频追问与论证结构`)**: The 5 sharpest questions this mind asks when reviewing a proposal.
4. If the user asks to **save/install** the distilled persona/framework as a Skill, write a clean, schema-valid `.opencorvus/skills/<kebab-slug>/SKILL.md` in the workspace (never overwriting unrelated files). If the user brings a live problem in the same request, immediately apply the distilled 4-layer framework to solve their concrete problem.

## 3. Entry Mode B — Multi-Lens Decision Council (`多维正交会诊`)

Triggered when the user brings a hard, ambiguous trade-off or dilemma (e.g., *"我们团队只有 4 个人，现在该不该自研一套工作流引擎？用多视角帮我推演"*, *"Diagnose our pricing & open-source moat dilemma with contrasting mental models"*):

1. Load `references/decision-council-matrix.md` (and inspect relevant workspace code/docs first if the dilemma concerns the current repository!).
2. **Frame the Real Bottleneck**: Restate the decision, irreversible vs reversible cost (one-way vs two-way door), and constraints in 3 crisp lines.
3. **Select 2–3 Orthogonal Cognitive Lenses with Genuine Tension** — never pick 3 thinkers who all say the exact same thing! Pair opposing optimization axes (for example: * Radical Simplicity / Data-Structure First* vs *Compound Platform Moat / Ecosystem Leverage* vs *Downside Ruin / Inversion Stress-Test*).
4. **Run Structured Point-Counterpoint**:
   - Let each lens attack the blind spots of the proposal AND challenge the hidden premise of the competing lens;
   - Synthesize a **Concrete Decision Recommendation** together with **Falsifiable Kill/Pivot Triggers** (*"Choose Path A today under constraints C1/C2; switch to Path B only when measurable metric M crosses threshold T"*).

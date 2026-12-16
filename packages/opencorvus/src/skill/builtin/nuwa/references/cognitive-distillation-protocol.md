# Cognitive Distillation Protocol — 4-Layer Mental Model Extraction

When distilling a person, engineering school, or domain thinker, extract **operational computation rules**, not biographical trivia.

## 1. Evidence Hierarchy (Highest to Lowest Signal)

Prioritize sources that reveal **real decisions under constraint**:

1. **Primary Artifacts**: Code reviews, architectural RFCs, shareholder letters, postmortems, essays, patents, lectures, or books authored directly by the subject.
2. **Repeated Cross-Context Decisions**: Decisions where the subject sacrificed something genuinely valuable (revenue, short-term speed, popularity, feature count) to protect a deeper invariant.
3. **Explicit Corrections & Rejections**: What they publicly criticized, deleted, or reversed — often higher signal than praise.

*Discard*: Unverified social-media quote graphics, generic platitudes ("work hard, focus on users"), or retrospective survivorship clichés.

---

## 2. The Four Operational Layers

### Layer 1: Core Mental Lenses (`核心心智透镜` — 3 to 5 lenses)
For each lens, specify:
- **Lens Name & First-Principles Premise**: What underlying reality or invariant does this lens track?
- **Reframing Transformation**: *"Most people ask `<Default Question>`; this lens reframes it into `<Structural Question>`."*
- **Boundary Condition**: Where does this lens break down or stop applying?

### Layer 2: Weighted Decision Heuristics (`带权重的决策启发式`)
Express heuristics as **explicit trade-off inequalities**, never vague virtues:
- *Bad (vague)*: "Values simplicity and performance."
- *Good (operational)*: "Data-structure clarity > code-path cleverness: if a function requires >3 nested special-case branches, redesign the data representation so the boundary case disappears before optimizing instructions."

### Layer 3: Inversion & Anti-Pattern Veto List (`逆向证伪与一票否决清单`)
List 4–6 concrete failure modes or proposals this cognitive framework immediately flags:
- What structural smells trigger an automatic **No**?
- What incentives or cognitive biases is this veto designed to neutralize?

### Layer 4: Diagnostic Questions & Reasoning DNA (`五问质询与论证基因`)
- **The 5 Razor Questions**: Concrete, falsifiable questions to run against any new plan, PR, or strategy document.
- **Argumentation Cadence**: How conclusions are structured (e.g., physical/asymptotic floor calculation first → bottleneck isolation → deletion of non-essential steps → automation last).

---

## 3. Compiling into a Reusable Project Skill (`.opencorvus/skills/<slug>/SKILL.md`)

When the user asks to save/compile the distilled mind as a reusable OpenCorvus Skill, follow OpenCorvus's strict frontmatter schema:

```markdown
---
name: <lowercase-kebab-slug>
description: Apply <Subject>'s first-principles cognitive framework (<2-3 core lenses>) to audit <target domain: architecture / product / strategy / investment> decisions.
aliases:
  - <Subject Name>
  - <Chinese Name / Domain Alias>
---

# <Subject> Cognitive Lens

## 1. Core Mental Lenses
...

## 2. Trade-Off Heuristics
...

## 3. Automatic Veto & Inversion Filters
...

## 4. Review Protocol (Apply Step-by-Step to User Input)
1. Identify the real physical, economic, or data-structure bottleneck in the user's artifact.
2. Run the 5 Razor Questions against concrete evidence (never invent facts).
3. Output: (a) Structural Blind Spots, (b) What to Delete/Simplify Immediately, (c) Concrete Recommendation & Falsifiable Trigger.
```

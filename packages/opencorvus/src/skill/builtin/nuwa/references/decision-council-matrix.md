# Multi-Lens Decision Council Matrix (`多维正交决策会诊`)

Use this protocol when the user faces an ambiguous, high-stakes trade-off where generic "pros and cons" lists fail to produce conviction.

## 1. Orthogonal Lens Selection Principle

Never convene three lenses that optimize the same objective. Pick **2 or 3 orthogonal axes** tailored to the problem domain so genuine structural tension exposes hidden assumptions:

| Decision Domain | Axis A (Constructive / Velocity / Craft) | Axis B (Structural / Data / Simplicity) | Axis C (Inversion / Moat / Downside Survival) |
| --- | --- | --- | --- |
| **System & Software Architecture** | **Scale & Distributed Throughput** (e.g., Jeff Dean: latency numbers, back-of-envelope capacity envelopes, graceful degradation) | **Data-Structure Radical Simplicity** (e.g., Linus Torvalds / Rob Pike: eliminate special cases, boring composable primitives, zero abstraction tax) | **Operational Failure & Blast-Radius Inversion** (e.g., Werner Vogels / SRE discipline: everything fails all the time, state recovery, rollback cost) |
| **Product & User Experience** | **End-to-End Taste & Cohesive Focus** (e.g., Steve Jobs: radical feature subtraction, zero-configuration defaults, emotional clarity) | **Tight Feedback Loops & Empirical Utility** (e.g., Paul Graham: solve an acute hair-on-fire pain for a narrow group now, avoid premature platformization) | **Workflow Lock-In & Compounding Habit** (e.g., Hamilton Helmer / 7 Powers: switching costs, counter-positioning, system-of-record gravity) |
| **Strategy, Pricing & Capital Allocation** | **Asymptotic Cost-Curve Disruption** (First-principles physics/unit-economics floor vs industry convention) | **Multidisciplinary Inversion & Incentives** (e.g., Charlie Munger: "show me the incentive and I will show you the outcome", avoid ruinous stupidity) | **Asymmetric Optionality & Barbell Risk** (Cap downside strictly on one-way doors; maximize cheap reversible experiments) |

*(Adapt specific thinkers or domain frameworks to the user's exact industry or named preferences; verify any factual claims about real figures rather than guessing.)*

---

## 2. Four-Stage Council Execution Structure

Keep the deliverable sharp, dense, and decision-oriented:

### Stage 1 · Bottleneck & Door Classification
- **Core Question**: State the real choice in one unambiguous sentence.
- **Reversibility**: Classify as **One-Way Door** (high migration/reputation/data-loss cost → optimize against catastrophic downside) or **Two-Way Door** (reversible within days/weeks → optimize for learning speed and simplicity).

### Stage 2 · Orthogonal Lens Diagnoses (2–3 Lenses)
For each lens:
- **Core Diagnosis**: What everyone else is ignoring about this problem.
- **Hard Critique of the Proposal**: Which part of the current plan fails this lens's veto filter.
- **Prescribed Move**: Concrete action under this lens.

### Stage 3 · Cross-Examination (`焦点交锋`)
Identify the **single sharpest disagreement** between the lenses (e.g., *"Lens A wants an extensible plugin bus now; Lens B argues premature extensibility before 3 real consumers creates permanent double-maintenance debt"*) and state **which hidden assumption decides who is right** (e.g., team size, external third-party untrusted code requirement, or release cadence).

### Stage 4 · Converged Verdict & Falsifiable Triggers (`最终裁决与转向阈值`)
Never end with *"it depends — balance both!"* Commit to a clear recommendation:
1. **Do Now**: The exact path to execute today under current facts.
2. **Explicitly Defer / Refuse**: What NOT to build or spend resources on right now.
3. **Falsifiable Pivot Trigger**: Concrete, observable threshold that justifies revisiting the deferred path (e.g., *"Keep in-process modules today; extract a separate worker protocol only if p95 memory exceeds 512 MB or untrusted third-party packages are admitted"*).

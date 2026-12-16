# Archify Diagram Paradigms & Structured Graph Data Contract

Select the paradigm(s) that match the user's actual engineering question. For complex systems, combine 2–3 complementary paradigms as switchable perspective tabs inside one HTML explorer.

## Shared Graph Data Schema (`ARCHIFY_MODEL`)

Structure every perspective around a deterministic data model so rendering, search, lineage BFS (Breadth-First Search), and export operate over one clean source of truth:

```js
const ARCHIFY_MODEL = {
  title: "OpenCorvus Session & Extension Architecture",
  subtitle: "Verified against HEAD · 3 interactive perspectives",
  perspectives: [
    {
      id: "topology",
      label: "01 · System Topology",
      paradigm: "layered-topology", // layered-topology | sequence-trace | data-lineage | state-machine | dependency-dag | pr-walkthrough
      summary: "End-to-end ownership from ingress routes through AgentLoop, ExtensionHost, and SQLite persistence.",
      layers: [
        { id: "ingress", label: "Ingress & UI Surfaces", tone: "blue" },
        { id: "control", label: "Session & Permission Control", tone: "indigo" },
        { id: "runtime", label: "Microkernel & Reversible Extensions", tone: "emerald" },
        { id: "storage", label: "Durable Storage & Blobs", tone: "amber" }
      ],
      nodes: [
        {
          id: "ext-host",
          layer: "runtime",
          col: 1,
          kind: "kernel", // service | kernel | store | external | actor | changed-added | changed-modified
          title: "ExtensionHost",
          badge: "LIFO Microkernel",
          summary: "Profile-aware reversible container for hooks, services, and dynamic tool providers.",
          metrics: ["19 profile flags", "0 domain imports"],
          evidence: {
            file: "packages/opencorvus/src/runtime/extension-host.ts",
            lines: "L322-L596",
            symbols: ["ExtensionHost.create", "resolveDynamicTools", "triggerHook"],
            invariants: [
              "Partial registration failure unwinds all registered disposers in strict LIFO order.",
              "Mechanically isolated from orchestrator/mission/expert-squad modules."
            ]
          }
        }
      ],
      edges: [
        {
          id: "e1",
          from: "tool-registry",
          to: "ext-host",
          kind: "sync-call", // sync-call | stream-event | data-write | control-gate | fallback-banned
          label: "resolveDynamicTools()",
          step: 1,
          detail: "Merges active ExtensionHost tool providers with built-in global tools and rejects duplicate IDs."
        }
      ]
    }
  ]
};
```

---

## 1. Layered System Topology (`layered-topology`)
- **When to use**: Explaining overall system architecture, package/module boundaries, microservice or monolith layering, control plane vs data plane.
- **Layout grammar**: Horizontal swimlane bands stacked top-to-bottom (`Ingress / Presentation` → `Application / Orchestration` → `Core Runtime / Domain` → `Persistence / External Adapters`).
- **Visual encoding**:
  - Distinct subtle band headers with left vertical accent bar (`3px`);
  - Solid edges (`stroke-dasharray: none`) for synchronous calls / ownership; dashed edges (`6, 4`) for async events / SSE / pub-sub; thicker accentuated edges (`2.2px`) for primary hot-path execution.

## 2. Request Lifecycle & Sequence Trace (`sequence-trace`)
- **When to use**: Tracing a concrete operation step-by-step (e.g., "What happens from user pressing Enter to streaming LLM chunks and tool execution?", OAuth handshake, transaction commit/rollback).
- **Layout grammar**: Actors/participants fixed across a sticky top lifeline header (`x` columns); numbered chronological steps (`01`, `02`, ...) flowing top-to-bottom (`y` rows) with activation bars on active lifelines and grouped frame boxes (`loop`, `guard`, `atomic tx`).
- **Interactive bonus**: Add a **Step Scrubber / Next-Prev Stepper** (`Step 1..N`) that walks the user through each step in sequence while opening the corresponding `file:line` evidence in the drawer.

## 3. Data Lineage & Transformation Pipeline (`data-lineage`)
- **When to use**: ETL pipelines, compiler/bundler stages, prompt assembly & compaction pipelines, financial/quantitative data flows, schema migrations.
- **Layout grammar**: Left-to-right (`LR`) staged columns (`Raw Source` → `Validation / Normalization` → `Transformation / Enrichment` → `Materialized Sinks`).
- **Visual encoding**: Show explicit **payload shape / schema chips** on nodes or edges (e.g., `JSONC` → `Config.Info` → `SHA-256 Generation`) and invariant badges (e.g., `Idempotent`, `Content-Addressed`, `Zero-Copy`).

## 4. Deterministic State Machine (`state-machine`)
- **When to use**: Task/Session lifecycles, lease/lock states, connection recovery, UI interaction states, protocol handshakes.
- **Layout grammar**: Initial state bullseye → primary happy-path spine left-to-right → retry/suspended loops above spine → terminal settled states (`Completed`, `Cancelled`, `Failed`) on right with double-ring border.
- **Visual encoding**: Every transition arrow MUST state `Trigger / [Guard] / Side-Effect` cleanly, and clicking a state lists valid incoming/outgoing transitions plus illegal transitions explicitly prevented by code.

## 5. Module Dependency & Clean-Architecture DAG (`dependency-dag`)
- **When to use**: Auditing package dependencies, hunting circular dependencies, verifying microkernel isolation boundaries.
- **Layout grammar**: Topological rank layers from leaf primitives (`@opencorvus-ai/util`) at bottom to composite entrypoints at top (or left-to-right). Highlight architectural boundary walls (e.g., forbidden cross-layer edges).

## 6. Pull Request / Diff Impact Walkthrough (`pr-walkthrough`)
- **When to use**: Visually explaining a branch diff, refactor, bug root-cause fix, or code review impact blast radius.
- **Visual encoding**: Color-code nodes by diff role:
  - `Added` (emerald badge `+ NEW`),
  - `Modified` (blue/amber badge `~ MODIFIED` with `+lines/-lines`),
  - `Deleted / Retired` (muted dashed strike-through),
  - `Unchanged Caller / Downstream Impact` (neutral card showing blast-radius verification).

# Dynamic

Dynamic is the default generation capability when the operator has not selected a Squad. Before Task creation, the native creator searches installed Squads and inspects promising candidates; it selects a very well matched Squad, or uses Dynamic when that search establishes no very well matched candidate. An explicit selection retains its own identity, capability grants and immutable package revision; existing Tasks keep their fixed package.

Its Orchestrator (with full `orchestrator-base`, lightweight read-only triage tools, and `team_collab`) automatically composes the smallest useful Task-local team across three orthogonal least-privilege capability envelopes:
- `dynamic-generalist`: read-oriented investigation, code/architecture/visual analysis, external research, and synthesis.
- `dynamic-builder`: repository mutation, implementation, work-artifact delivery, and managed worktree isolation.
- `dynamic-verifier`: independent executable verification, testing, scripting, and live browser/visual acceptance without edit/write/patch tools.

Each expert carries a durable Task-local charter (`name`, `responsibility`, `boundary`, `expected_result`, `depends_on`, optional `owned_paths`, `model`, and `max_steps`) projected into its Session, Orchestrator state, and Overlay UI. Parallel experts collaborate directly through event-sourced `team_collab` (peer-to-peer/broadcast messages and a shared team board with atomic lock-and-claim and dependency checks) while `dispatch_agents.join_mode` supports both synchronized waves (`"all"`) and incremental streaming wakes (`"any"`).

Scheduling remains evidence-driven with no Host workflow state machine. Original acceptance, actual permissions, independent verification, capacity, and workspace isolation remain binding. No `virtual_workflows` declaration is required. Use Generate Expert Squads when the authorized deliverable is a persistent installable package.

---
name: dynamic-team-method
description: Compose and coordinate a lean Task-local Agent team across read-only analysis, mutating delivery, and independent executable verification with shared board and peer messaging.
---

# Dynamic Team Method

Use this Skill only inside `builtin/dynamic`. It defines a lightweight runtime composition and team-collaboration method, not Expert Squad package authoring.

## 1. Ground and decide whether to split

Start from the requested outcome, current authoritative inputs, acceptance criteria, and real workspace layout. The Orchestrator may inspect key entry files (`read`, `glob`, `search_code`, `list`) before splitting so member boundaries and `owned_paths` are exact. Keep one member when the work is small, sequential, or shares one mutable surface. Split only when independent partitions can progress in parallel or when producer/verifier separation is required.

## 2. Select the narrowest capability envelope per member

For each member in `dispatch_agents.team`, specify:
- `name`: short descriptive Task-local name (shown to the team and in the UI);
- `target`:
  - `dynamic-generalist`: read-only scouting, planning, code/architecture/visual analysis, external research, and synthesis;
  - `dynamic-builder`: implementation, repository/artifact mutation, and worktree-isolated delivery;
  - `dynamic-verifier`: independent executable tests, typechecks, scripts, numerical checks, and live browser/visual acceptance (no edit/write/patch tools);
- `responsibility`, `boundary`, `expected_result`, `depends_on`;
- `owned_paths`: explicit file/directory scopes (required for concurrent writers to prevent merge collisions);
- optional `model` (`provider/model`) and `max_steps` (`1..200`) to scale effort to subtask complexity.

## 3. Choose topology, `join_mode`, and shared board

Represent the smallest dependency graph clearly (for example, `scout-a || scout-b -> build-api || build-ui -> verify-e2e`).
- Use `join_mode: "all"` (default) for barrier joins where the next step needs every branch.
- Use `join_mode: "any"` for streaming pipelines, competing hypotheses (cancel losing workers via `cancel_subagent` once evidence decides), or fast-fail replanning.
- For multi-wave or multi-member delivery, seed a shared team board via `team_collab(action="create_item")` with explicit `depends_on` and `owned_paths`. Members atomically claim ready items with `claim_item` and record status + `evidence_locators` with `update_item`.

## 4. Coordinate directly without bloat

Use `team_collab`:
- `send_message` (`to="member"` + `to_member`, `to="all"`, or `to="orchestrator"`): exchange concise interface contracts (`kind="contract"`), high-signal discoveries (`finding`), handoffs (`handoff`), questions (`question`), or collision warnings (`warning`).
- `read_messages` / `roster`: check incoming peer updates and active team/board state before starting dependent work or finalizing a handoff.
- Keep large artifacts in the Task Artifact catalog and cite typed `evidence_locators` rather than pasting raw payloads into messages.

## 5. Reconcile real evidence and verify independently

Open the next frontier only from settled real messages, `read_agent_message`, Tool/Result evidence, Host observations, and shared board status. Preserve disagreement and unknowns. Whenever code, UI, or deliverables are mutated, verify acceptance independently (typically via `dynamic-verifier`) before declaring the Task complete.

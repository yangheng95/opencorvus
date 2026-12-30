# Project Deletion Missing Unjournaled Managed Worktree Settlement Fix

## Recall

- **User Original Request**:
  - User reported on macOS (`OpenCorvus 0.3.17`): "我的mac删除项目弹出409了".
  - Provided real macOS backend logs (`2026-12-30T055921-97408-1.log` and `2026-12-30T061004-98564-1.log`) showing 3 repeated `DELETE /project/current` HTTP 409 failures (`requestID`: `433fa656-75a1-4a0e-9af4-007665564871`, `2b615f9d-9138-4bc1-bb68-053f2bb1f401`, `7b22465d-b244-44e2-8dac-cd1313f65072`) with:
    - `name: "ProjectDeletePendingError"`, `stage: "runtime-settlement"`
    - `projectID: "prj_hO4tReX9uDGkZKnqDxhn"`
    - `directory: "/Users/TA260820004002/ai/daily/.runtime/opencorvus-harness-audit-20261226/sandbox-repo"`
    - `cause: Error: Project worktree deletion cannot capture a missing unjournaled child: /Users/TA260820004002/ai/daily/.runtime/opencorvus-harness-audit-20261226/sandbox-repo/.opencorvus/.r/project/worktrees/ses-hit8fwic2cxatr2oouxf`
  - Confirmed offline child log lines (`302`, `360`): `skipping offline registered project directory during global config validation` for the same child worktree path.
- **Acceptance Criteria**:
  1. Deleting a Project whose registered managed worktree sandbox directory is already missing on disk (`ENOENT`/`ENOTDIR`) and unjournaled commits cleanly (`200`, `status: "committed"`, Project removed from SQLite) whether Git already pruned the worktree, still retains a `prunable` worktree registration, or the entire primary Project directory is absent/non-Git.
  2. When a missing unjournaled managed worktree still has an unlocked `prunable` Git registration in an existing Git primary directory, Project deletion prunes only that exact dead Git worktree registration (`git worktree remove --force <path>`) without touching sibling worktrees; deletes the branch only when exclusive creation ownership (`WorktreeReadiness.missingBranchOccurrenceID`) and merged state are both proven; and preserves unmerged or unproven branches intact.
  3. Sibling `WorkspaceTable` children whose managed worktree directories are already missing on disk and unjournaled retire cleanly under the exact Project deletion fence (`assertProjectDeletionRegistryAdmission`) and `ProjectDirectoryAdmission` (`kind: "reclamation"`), leaving zero `WorkspaceTable` rows before `deleteProjectRows`.
  4. All existing safety and crash-recovery invariants remain strictly preserved:
     - Journaled crash recovery (`ProjectWorktreeDeletion` `heads[0]` and `WorkspaceLifecycle` `"deleting"` entries) continues to resume from its frozen `ManagedRemovalPlan v3`.
     - Present managed worktrees still capture `ManagedRemovalPlan v3` and enforce `WorktreeDirtyError`, `WorktreeUnmergedError`, exact physical occurrence, and replacement rejection.
     - Legacy v2 numeric journals still fail parsing with `z.ZodError` and are never silently upgraded or skipped.
     - Active or unrecovered `ProjectDirectoryAdmission` rows (including crashed external reclamations) and locked/non-prunable Git registrations still block deletion.
     - Calling Project deletion on an absent primary directory never recreates the deleted Project directory on disk via `ProjectGitLock`.
- **Hard Constraints (`AGENTS.md` & `specs/current/architecture/03-control.md`)**:
  - Single source of truth; no fallback hacks, shadow states, or filesystem bypasses.
  - Never mutate `ProjectTable.sandboxes` before `deleteProjectRows` (keep exact fenced registry snapshot invariant in `assertProjectDeletionRegistryAdmission`).
  - Positive contract tests only; no UI automated tests; preserve all unrelated dirty/untracked files in the shared workspace; commit and auto-push to `origin/main` without dispatching any release.
- **Files Read & Repo-Wide Searches Completed**:
  - `packages/opencorvus/src/project/delete.ts`, `worktree-deletion.ts`, `deletion-registry.ts`, `deletion-cleanup.ts`, `deletion-manifest.ts`, `directory-admission.ts`, `project.ts`, `project-identity.ts`, `project-sandboxes.ts`, `instance.ts`, `instance-admission.ts`, `instance-preparation.ts`, `instance-api.ts`
  - `packages/opencorvus/src/workspace/workspace.ts`, `lifecycle.ts`, `physical-ownership.ts`
  - `packages/opencorvus/src/worktree/reclaim.ts`, `removal.ts`, `removal-preflight.ts`, `removal-identity.ts`, `readiness.ts`, `registry.ts`, `git-operations.ts`, `git-lock.ts`, `project-api.ts`, `gc.ts`, `index.ts`
  - `packages/opencorvus/src/server/routes/project.ts`, `http-app.ts`, `project-route-context.ts`, `persisted-project-context.ts`
  - `packages/overlay/src/app/ledger-projects.ts`, `packages/overlay/src/services/workspace/projects.ts`
  - `specs/current/architecture/03-control.md`
  - `packages/opencorvus/test/workspace-lifecycle.test.ts`, `project-directory-exact-occurrence.test.ts`, `project-delete-conflict-contract.test.ts`, `project-directory-and-worktree-gc.test.ts`
  - Full-repo `rg` searches for `deleteProject`, `ProjectWorktreeDeletion`, `prepareDeleteForProjectDeletion`, `captureManagedRemovalPlan`, `retireMissingManagedWorktree`, `WorktreeUnmergedError`, `Workspace.remove`, and `ENOTDIR`.

## Root-Cause & Horizontal Audit

### Observable Symptom & Direct Trigger
- `DELETE /project/current` fails permanently with HTTP 409 `ProjectDeletePendingError` (`stage: "runtime-settlement"`), caused by:
  `ProjectWorktreeDeletion.prepare` (`packages/opencorvus/src/project/worktree-deletion.ts:207`) throwing `Project worktree deletion cannot capture a missing unjournaled child: <path>`.

### Control-Flow & Data-Flow Root Cause
1. During `deleteProject()`, `projectRootRemovalPreflightBeforeManagedChildSettlement` calls `Worktree.preflightManagedRemoval`, which explicitly skips missing directories (`if (await directoryNamespaceMissing(directory)) continue`).
2. Next, `settleProjectWorktreeChildren` classifies every `registryAdmission.snapshot.sandboxes` path via `Worktree.isManagedWorktreeDirectory(project.worktree, directory)`. Because `canonical()` resolves missing paths through their nearest existing ancestor, a missing managed worktree sandbox still classifies as managed and enters `ProjectWorktreeDeletion.prepare`.
3. `ProjectWorktreeDeletion.prepare` was designed assuming any missing directory at that stage could only be a crash-recovery replay of an earlier `deleteProject()` run (`heads[0]` exists). When the managed worktree directory was removed externally (manual `rm -rf`, external harness cleanup, `git worktree remove`, or deleting the entire project directory), no `ProjectWorktreeDeletion` journal exists (`heads[0] === undefined`), so `prepare` unconditionally throws, permanently deadlocking `DELETE /project/current` across retries and process restarts.

### Horizontal Sibling Findings (Same Shared Mechanism)
1. **Sibling 1 (`Workspace.prepareDeleteForProjectDeletion`)**: In `packages/opencorvus/src/workspace/workspace.ts:595-619`, if a `WorkspaceTable` row has no `"deleting"` journal and its managed worktree directory is already missing on disk, `captureManagedRemovalPlan` calls `ProjectDirectoryAdmission.observeDirectory`, throwing `ENOENT` and producing the exact same permanent HTTP 409 `ProjectDeletePendingError`.
2. **Sibling 2 (Missing primary directory + `ProjectGitLock`)**: If the entire primary project directory is deleted on disk, calling `withGitLock` would invoke `fs.mkdir(path.dirname(target), { recursive: true })` (`git-lock.ts:183`) and recreate `<primary>/.opencorvus/.r` on disk. Missing-child retirement must check primary directory existence and `Project.isGitRepo` before taking `withGitLock`.
3. **Sibling 3 (Session ownership during `deleteProject`)**: Existing `reclaim.ts:assertNoExternalDurableDirectoryOwner` treats every non-deleted `SessionTable` row as an external owner. During `deleteProject`, Sessions belonging to the Project being deleted (such as `ses-hit8fwic2cxatr2oouxf`) remain in `SessionTable` until `deleteProjectRows` commits. External ownership checks during `project_delete` must exclude the dying Project's own Sessions while still blocking Sessions/sandboxes owned by other Projects.
4. **Sibling 4 (`ENOTDIR` parity)**: `directoryNamespaceMissing` (`git-operations.ts`), `namespacePresentSync` (`removal-identity.ts`), `ProjectWorktreeDeletion.prepare` (`worktree-deletion.ts`), and `ProjectDirectoryAdmission.resolve` / `resolveSync` / `directoryPresentSync` (`directory-admission.ts`) only treated `ENOENT` as absent; treating both `ENOENT` and `ENOTDIR` aligns with `project-identity.ts:isMissingPathError`, `deletion-manifest.ts`, and `delete.ts`.

## Implementation Plan

1. **`packages/opencorvus/src/worktree/git-operations.ts`, `removal-identity.ts`, `project/directory-admission.ts`**:
   - Treat `ENOENT` and `ENOTDIR` consistently in `directoryNamespaceMissing`, `namespacePresentSync`, and `ProjectDirectoryAdmission.resolve` / `resolveSync` / `directoryPresentSync`.
2. **`packages/opencorvus/src/worktree/readiness.ts`**:
   - Allow optional explicit `owner` parameter in `missingBranchOccurrenceID(directory, branch, owner = caller())`.
3. **`packages/opencorvus/src/worktree/reclaim.ts` & `project-api.ts`**:
   - Add single-source `retireMissingManagedWorktreeForProjectDeletion({ projectID, projectGeneration, primaryDirectory, directory, workspaceID, projectDeletionAdmission, onSettle, signal })`:
     - Validates `projectDeletionAdmission` (`assertProjectDeletionRegistryAdmission`), `isManagedWorktreeDirectory`, and `directoryNamespaceMissing`.
     - Acquires deterministic `ProjectDirectoryAdmission` (`kind: "reclamation"`, `operationID` scoped to `project-delete-missing:<projectGeneration>:<directoryKey>`) so active operations or unrecovered external reclamations still block, dead registrations clear atomically, and concurrent recreation is fenced.
     - Re-verifies `!namespacePresentSync(directory)`, `assertNoExternalDurableDirectoryOwner` excluding only the dying Project's own sandboxes and Sessions, and `assertWorkspaceOwnership`.
     - When primary directory is missing or `!Project.isGitRepo(primaryDirectory)`, skips `withGitLock` (never recreating the deleted directory) and atomically settles `ProjectDirectoryAdmission` + `assertProjectDeletionRegistryAdmission` + `onSettle?.(db)`.
     - When primary directory exists and is a Git repo, enters `withGitLock`:
       - Reads `git worktree list --porcelain` and matches `directory`.
       - If no Git registration exists -> settles admission + `onSettle` cleanly.
       - If registration exists -> refuses if `locked` or `!prunable` or directory reappeared; verifies external owners on `registration.path`; prunes ONLY that exact registration via `git worktree remove --force <registration.path>`; deletes `refs/heads/<branch>` via CAS `update-ref -d` ONLY when exclusive registration + `WorktreeReadiness.missingBranchOccurrenceID` + `inspectWorktreeBranchMergeState === "merged"` are all proven (preserving unmerged or unproven branches intact); verifies registry cleared; settles admission + `onSettle` atomically.
     - Exports `retireMissingManagedWorktreeForProjectDeletion` and `directoryNamespaceMissing` through `packages/opencorvus/src/worktree/project-api.ts`.
4. **`packages/opencorvus/src/project/worktree-deletion.ts`**:
   - In `prepare`, parse `scopedOccurrences` first (keeping legacy v2 `z.ZodError` intact). When `!observed`: return `heads[0]` if a prior journal exists, otherwise return `undefined` (missing unjournaled child).
5. **`packages/opencorvus/src/workspace/workspace.ts`**:
   - In `prepareDeleteForProjectDeletion`: preserve existing `"deleting"` journal lookup first; if `directoryNamespaceMissing(row.config.directory)` with no prior journal, return `undefined`.
   - Add `retireMissingForProjectDeletion(input, admission)` under `WorkspaceLifecycle.withIdentityOwner`, calling `Worktree.retireMissingManagedWorktreeForProjectDeletion` with an atomic `onSettle(db)` that verifies row identity (`sameInfo`) and deletes the `WorkspaceTable` row inside the same SQLite transaction as `ProjectDirectoryAdmission.settle` and `assertProjectDeletionRegistryAdmission`.
6. **`packages/opencorvus/src/project/delete.ts`**:
   - Update `settleProjectWorktreeChildren` to separate journaled/present children from missing unjournaled children for both `WorkspaceTable` rows and non-Workspace managed sandboxes:
     - Freeze all live/journaled child journals first before any destructive effect.
     - Reduce & assertCommitted all journaled Workspace entries, then retire missing unjournaled Workspace rows.
     - Reduce & assertCommitted all journaled managed sandbox entries, then retire missing unjournaled managed sandboxes via `Worktree.retireMissingManagedWorktreeForProjectDeletion`.
7. **Focused Positive Tests (`packages/opencorvus/test/project-delete-missing-worktree.test.ts`)**:
   - Missing managed sandbox already pruned from Git (with a Session owned by the dying Project pointing at that sandbox) -> `DELETE /project/current` commits (`200`, `status: "committed"`).
   - Missing managed sandbox with `prunable` Git registration (merged owned branch -> prunes registration & deletes branch; unmerged owned branch -> prunes dead registration & preserves unmerged branch; unproven legacy/manual worktree without readiness receipt -> prunes dead registration & preserves branch).
   - Entire primary Project directory + managed sandbox deleted on disk -> `deleteProject` commits cleanly AND does NOT recreate the deleted Project directory on disk.
   - Missing unjournaled `WorkspaceTable` child -> `deleteProject` prunes dead Git registration, retires `WorkspaceTable` row, and commits cleanly.
   - Safety boundary positive tests: locked prunable worktree and active external `ProjectDirectoryAdmission` reclamation still return 409 `ProjectDeletePendingError` and preserve Project state.

## Verification Log

- `bun test packages/opencorvus/test/project-delete-missing-worktree.test.ts packages/opencorvus/test/project-delete-conflict-contract.test.ts packages/opencorvus/test/project-directory-exact-occurrence.test.ts`: **12 pass, 0 fail** (35 assertions, 53.00s).
- `bun test packages/opencorvus/test/workspace-lifecycle.test.ts`: **18 pass, 0 fail** (53 assertions, 231.22s).
- `bun run --cwd packages/opencorvus typecheck`: **passed** (`tsc --noEmit`, exit code 0).
- `bun run check:architecture-index`: **passed** (`21 current documents indexed, 100 local Markdown targets verified`).
- `bun run check:module-topology`: **passed** (`2175 modules, 13257 static edges, static cycles 0; server cycles including literal imports 0; 11 clean imports passed`).

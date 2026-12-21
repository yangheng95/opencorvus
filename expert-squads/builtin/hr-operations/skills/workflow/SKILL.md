---
name: hr-operations-workflow
description: Use the suggested Human Resources & Organization Operations evidence chain with exact Artifact discovery, complete reads, explicit source selection, parallel analysis, audit, and canonical publication.
---

# Human Resources & Organization Operations workflow

`people-operations-plan` is an optional collaboration example. Schedule each useful responsibility from actual input dependencies and evidence. The analyses can proceed independently once the shared dossier is available. The synthesis node waits for both. The fact-check node has exactly one direct producer predecessor.

Workers enumerate the current Task catalog, choose by exact type and immutable producer provenance, completely read selected Artifacts, call `artifact_select`, and publish one codec-valid output through `hr-operations/shared/publish-hr-operations-artifact`. Dispatch prose carries intent and scope only. The final writer rereads, verifies, and commits the canonical Markdown, obtains `merged` from `merge_back` when available, completely reads the final file from the exact immutable returned `primary_head`, passes that same value as `artifact_snapshot.source_commit`, publishes the terminal Artifact with its resource set, and publishes identical commit bytes through `document@1`. It performs no write or Git mutation after merge. When already operating in the primary project without `merge_back`, it omits `source_commit` and snapshots the reread file directly.

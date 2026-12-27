# Public website and Registry architecture

This document is the current authority for the `opencorvus.com` runtime, Expert Squad website Registry, and RackNerd delivery boundary.

## Generated backend boundary

The backend owns the entry list and generator in
`packages/opencorvus/script/generate-website-boundary.ts`. It emits runtime
JavaScript re-exports and the reachable TypeScript declarations under
`packages/opencorvus/script/website-boundary/`. Only declaration imports
extend the consumer type graph. Implementation imports stay with the backend.

The website owns its build scripts under `packages/web/script/`, including
`generate-platform-facts.ts`, `generate-public-market.ts` and
`generate-expert-squad-distribution.ts`. They import the generated entry points
for the tool and artifact catalogs, Expert Squad inventory, archive and
Registry operations. The website owns presentation, distribution and public
Market projections. Backend changes to this contract go through the generator.
Run `bun packages/opencorvus/script/generate-website-boundary.ts` to regenerate
and `bun packages/opencorvus/script/generate-website-boundary.ts --check` to
verify the checked-in output. The public Market generator runs the check
before consuming the distribution.

## Serving boundary

- Website archive and deployment jobs check out the product tree with non-cone sparse rules `/*` and `!/specs/`. The website build excludes only `specs/artifacts/`, retaining current architecture and dated records required by the production configuration asset checker. The root changelog, generated API references and all production resources remain in the checkout; generated fixed-point validation and the original job/whole-release deadlines still apply.
- Astro remains a static build for landing, documentation, download, trust, and publishing pages. English and Simplified Chinese Market list/detail routes plus `/api/registry/v1/**`, the exact page-view route `/api/site/v1/views`, and `/health/**` are the only on-demand routes in the single bundled Astro runtime.
- Caddy is the sole public Transport Layer Security (TLS) endpoint. It serves `/srv/opencorvus/current/client` directly and proxies the exact Market, Registry API, page-view API and health matchers to `opencorvus-web.service` on `127.0.0.1:4321` without rewriting the public path.
- Signed deployment archives normalize modification times. For GET and HEAD requests, Caddy serves directory indexes, `.html`, `.md`, `/downloads/latest.json` and `/expert-squads/catalog.json` with `no-store, max-age=0`. It discards both metadata validators on requests and responses.
- Mutable root files (the favicon, both web manifests, `og.png`, both application icons, `robots.txt` and `theme.json`) use `public, no-cache, must-revalidate`. Caddy discards request and response validators derived from size and modification time, so equal-size replacements are served on revalidation. Byte ranges remain available.
- Other files under `/media/`, `/papers/`, `/games/` and `/demos/`, plus `/examples/parcel-notes.zip`, use `public, no-cache, must-revalidate`. Caddy removes `If-None-Match` and `If-Modified-Since` from requests and `ETag` and `Last-Modified` from responses. Equal-size replacements serve current bytes, including byte ranges. Content-addressed Squad archive, catalog, signature and bundle directories retain one-year immutable caching. The deployment workflow tests the production routes with an isolated Caddy process.
- `opencorvus-web.service` runs as the locked `opencorvus-web` identity. Its only writable boundary is `/var/lib/opencorvus-web`; application releases under `/srv/opencorvus/releases` are immutable.
- `/srv/opencorvus`, immutable releases, and `current`/`previous` are root-owned and not writable by the Secure Shell (SSH) deploy identity. That identity can write only a candidate under `incoming`; the activator copies it to root-only scratch before verification and mutation.
- Market requests read only the active SQLite publication. A missing record returns 404. A registry read failure returns a localized 503 page with a reload link and `Cache-Control: no-store`. Generated TypeScript facts, the signed static catalog, release files, and the removed filesystem simulation are not runtime query fallbacks.

## Registry authority

- `/var/lib/opencorvus-web/registry.sqlite3` is the sole website metadata authority. One SQLite writer uses foreign keys, Write-Ahead Logging (WAL), full synchronous commits, bounded cache/journal settings, a strict schema fingerprint, executable digest/ordinal/count constraints, and one active-publication pointer.
- Revision tables own identities, immutable version/digest bindings, pillars, agents, workflows, nodes, dependencies, configuration counts and archive-response counters. Publication-scoped tables (`publication_locale`, `publication_agent_locale`, `publication_workflow_locale` and `publication_workflow_node_locale`) own bilingual copy. Each `publication_revision` stores the publication order and projected capability counts (`projected_skills`, `projected_tools` and `projected_mcp`).
- Immutable ZIP bytes live at `/var/lib/opencorvus-web/blobs/sha256/<prefix>/<sha256>.zip`. SQLite stores their digest, size, file count, public publication path, and content-addressed relative path; ZIP bodies are not SQLite Binary Large Objects (BLOBs).
- `UNIQUE(namespace, squad_id, version)` makes a version immutable. Reimport reconstructs every public fact from the ZIP, compares every signed-catalog field, verifies the normalized relational projection against its canonical SHA-256, and returns a typed conflict on drift.
- Readiness verifies the schema fingerprint, SQLite integrity and foreign keys, active inventory/resource counts, normalized-fact digests, and every active archive's bytes and SHA-256. Its publication binding is the signed catalog SHA-256 plus total/embedded/importable counts.

## Trust boundaries

- The existing signed catalog/bundle remains the desktop bulk-install trust contract. Continuous Integration (CI) holds the Ed25519 private key temporarily; RackNerd never receives a signing private key.
- The same primary Ed25519 key signs `DEPLOY_SHA256SUMS`, which covers the exact `client/` and `server/` file set. The root activator verifies that signature with `/etc/opencorvus/deploy-signing-public.pem`, requires exact file-set equality, then verifies every file digest before any privileged mutation.
- The deploy sudo rule is `NOSETENV` with `env_reset` and a fixed secure path. When effective user ID is root, the activator also clears all path/owner/service overrides and sets its own fixed `PATH`; test injection exists only for non-root harness execution.
- Routine activation can transactionally update only Caddy, the web service unit, and the activator from a complete signed deployment. The backup program/service/timer, sudo rule, and deployment public key are separately preinstalled root-bootstrap contracts; activation compares the signed candidate bytes to those root-owned copies and fails closed on drift. Updating a bootstrap contract requires an announced manual root operation with validation and a retained prior copy. The deploy account's self-authored tar/checksum pair has no root authority.
- The pinned deployment public key is a separate root-owned server trust root even when its bytes match the browser catalog key. Primary-key rotation must provision and verify the new root key through an announced manual root boundary before CI promotes the new private signer.

## Activation, rollback, and backup

- Persistent state never enters a release directory. Activation stops the writer, creates a checksum-bound `VACUUM INTO` snapshot, imports the signed candidate, switches the release pointer, starts the service, reloads Caddy, and proves static bytes, readiness, both locales, detail pages, and one exact archive binding.
- The exceptional `reset-v1` transition applies only to the exact legacy version 1 checksum and schema fingerprint. After taking the rollback snapshot, the activator provisions a separate current database from the signed publication, verifies zero download and view counters, checks readiness and checkpoints the database. It rejects leftover sidecars, atomically replaces the database and syncs the parent directory. Legacy counters remain in the rollback snapshot. Recognized non-legacy schemas follow the data-preserving migration and import path. An unknown fingerprint aborts activation.
- Root-trusted rollback snapshots, Caddy/unit/activator copies, and state markers live under a separate root-only directory outside the web service's writable boundary. Failure restores the previous database or recorded database-absent state, prior release pointer, trusted control files, service/timer enablement, and then proves the restored dynamic or one-time legacy static release.
- Pre-activation state is retained for the four newest activations. A hardened daily systemd timer creates consistent snapshots and retains seven daily plus four weekly local copies; each snapshot has a checksum and a SHA-256 inventory of every immutable blob needed to restore it. Off-host replication must copy the snapshot and every inventory-bound blob, verify both at the destination, and pass a real restore drill before production is declared complete. A database-only copy is not a Registry backup.
- Activation, rollback, and scheduled backup serialize through one state-root file lock. The signed activator update remains inside the recoverable transaction; inbox/release/backup pruning occurs after the commit point and is non-fatal cleanup.
- The baseline registry-control executable is built as `bun-linux-x64-baseline` in CI. The Astro module runs under the pinned server Bun runtime.
- Registry import reconstructs canonical package declarations from archive bytes through the shared declaration loader. That path is independent of Task execution and native rendering packages. Executable package-tool introspection is loaded at its actual asynchronous validation call, preserving the same runtime and validation authority.

## Public product contract

- Public mutation endpoints are closed. New Squads enter through repository review, canonical archive generation, CI signing, and transactional import; the server has no publisher identity, namespace ownership, or signing authority.
- Exact archive responses are counted only after the persistent file passes SHA-256/size verification and immediately before a `200` response begins. The value means archive responses, never users, installations, activations, or popularity.
- The detail-page action reports preparing, completed, and failed states through an accessible live region. Download does not install or activate a Squad.
- Public and documentation footers share `ViewCount.astro`. A page load with one or more counters sends one `POST /api/site/v1/views`. Reloading counts again. The endpoint requires the configured canonical `Origin` and `Sec-Fetch-Site: same-origin`. A rejected write returns `403 site_view_origin_rejected`. `GET` reads the counters without incrementing them. Both successful responses are uncached (`Cache-Control: no-store`) and contain `protocol: "opencorvus/site-views@1"`, `month` (UTC `YYYY-MM`), `monthViews` and `totalViews`.
- The Registry uses SQLite schema version 3 in `registry.sqlite3`. Each publication membership (`publication_revision`) owns its distribution metadata (`archive_sha256`, `archive_path` and `disposition`), so the same Squad revision can be distributed differently across publications. The public HTTP routes remain under `/api/registry/v1/`. Visitor data in that database consists only of page-view aggregates. One transaction increments the UTC bucket in `site_view_month` and the singleton in `site_view_summary`. The sum of the monthly buckets must equal the lifetime total. The counter uses no visitor identity, cookie, enrollment or per-reader history. The footer formats the returned counts in the current language and shows an unavailable state if recording fails.
- Desktop downloads use the release workflow’s `opencorvus/website-downloads@1` manifest at `packages/web/public/downloads/latest.json`. Astro embeds the desktop groups and publishes the same file. A source build without this file skips installer links and archives the site with zero downloads. A selected release must project at least one supported desktop installer. Its release page and asset URLs must match the configured repository, release tag and encoded asset filenames exactly.
- OcHeader navigation links to the Product Film (`#video`), 5-Domain Self-Evolution Demos (`#gallery`), Expert Squads, Docs, Blog and Releases. The footer systems-overview link reaches the localized `/blog/research/` entry; its interactive HTML reader and synchronized PDF are self-contained static website assets under `/papers/self-authored-paper/`. Website builds and downloads do not depend on external manuscript branches. The separate Starlight documentation header/sidebar keep their documentation-specific hierarchy.

## Product entry points

- Root `CHANGELOG.md` is the sole authored release-history source. Each dated version contains explicit zh-CN and en-US bodies, both required by the shared util parser alongside normalized compact/numbered beta identities. GitHub publication includes both language sections; `/changelog/` and `/zh-cn/changelog/` select the corresponding body, summary, language and calendar date. Deleted Release history stays source-linked. Changelog edits trigger the signed website workflow; no separate website history database or copied Markdown authority exists.

- Public and documentation pages use one `LocaleBoot` and one `opencorvus.public-locale` preference. Explicit page URLs establish the language; only the root homepage applies the saved/browser preference before first paint. The existing Starlight language selector opens the same document in the chosen language, whose head records that choice before a return to the homepage. Language selection has no separate documentation preference or theme policy.

- Documentation code frames load their terminal title and copy feedback from the existing website i18n catalogs. The Starlight dependency patch distinguishes filesystem document URLs from HTTP route URLs in its locale callback; filesystem documents use the existing collection-path resolver, including Windows paths.

- Both homepage locales lead directly with the product story and real self-evolution recordings rather than architecture prose: a compact video-first hero (`#download` / `#video`) featuring the manifest-bound desktop download control and a locale-specific click-to-play 16:9 YouTube product film stage (`i-rB-R5MM2w` English Office film with `/media/showcase/home-rsi-video-poster-en.png` on `/`; `O0Al8Qz6kKs` Chinese film with `/media/showcase/home-rsi-video-poster.png` on `/zh-cn/`) and chapter jump pills, followed immediately by the 5-domain self-evolution video demo gallery (`#gallery`, `OcCaseGallery.astro` backed by `src/content/case-gallery.ts` and static MP4/poster/WebVTT assets under `public/media/demos/` covering Engineering, Copywriting, Office & Ops, Research, and K-Line Investing) and a minimal closing download/quickstart CTA (`#start`) with quiet links to deep technical documentation and blog articles (`#reading`). `landing-copy.ts` supplies shared landing, benchmark and squad-composition copy.
- `OcLanding.astro` owns the manifest-bound download control, including viewport-aware placement and the full-control outside-click boundary. `brand:assets` produces supporting bilingual SVGs (reusing `execution-graph.ts` and `execution-copy.ts`) and the original logo/gradient social preview. Blog and documentation composition views share the same copy and catalog projection.
- Detailed editorial content has one Markdown source in `src/content/blog/{root,zh-cn}`. The build-time `blog` collection validates locale, key, category, order and optional visual kind. `/blog/` and `/zh-cn/blog/` group cases, mechanisms, research and practice; article routes are statically generated and counterpart language links use the same key. Blog content does not participate in Registry publication or change its persistence/API contract.

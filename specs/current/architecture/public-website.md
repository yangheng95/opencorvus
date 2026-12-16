# Public website and Registry architecture

This document is the current authority for the `opencorvus.com` runtime, Expert Squad website Registry, and RackNerd delivery boundary.

## Serving boundary

- Website archive and deployment jobs check out the product tree with non-cone sparse rules `/*` and `!/specs/`. The website build excludes only `specs/artifacts/`, retaining current architecture and dated records required by the production configuration asset checker. The root changelog, generated API references and all production resources remain in the checkout; generated fixed-point validation and the original job/whole-release deadlines still apply.
- Astro remains a static build for landing, documentation, download, trust, and publishing pages. English and Simplified Chinese Market list/detail routes plus `/api/registry/v1/**`, exact visitor routes `/api/site/v1/visitors` and `/api/site/v1/visitors/current`, and `/health/**` are the only on-demand routes in the single bundled Astro runtime.
- Caddy is the sole public Transport Layer Security (TLS) endpoint. It serves `/srv/opencorvus/current/client` directly and proxies the exact Market, Registry API, visitor-count API and health matchers to `opencorvus-web.service` on `127.0.0.1:4321` without rewriting the public path.
- Signed deployment archives normalize file modification times. GET/HEAD document paths (directory indexes and `.html`) and mutable download/catalog pointers therefore use `no-store, max-age=0`, discard metadata conditional validators before serving and omit metadata response validators. Content-addressed Squad archive/catalog/signature/bundle directories retain one-year immutable caching; other assets retain normal conditional and range serving. The deployment workflow verifies these HTTP contracts with a real isolated Caddy process using the production routes, independently of browser visual acceptance.
- `opencorvus-web.service` runs as the locked `opencorvus-web` identity. Its only writable boundary is `/var/lib/opencorvus-web`; application releases under `/srv/opencorvus/releases` are immutable.
- `/srv/opencorvus`, immutable releases, and `current`/`previous` are root-owned and not writable by the Secure Shell (SSH) deploy identity. That identity can write only a candidate under `incoming`; the activator copies it to root-only scratch before verification and mutation.
- Market requests read only the active SQLite publication. Generated TypeScript facts, the signed static catalog, release files, and the removed filesystem simulation are not runtime query fallbacks.

## Registry authority

- `/var/lib/opencorvus-web/registry.sqlite3` is the sole website metadata authority. One SQLite writer uses foreign keys, Write-Ahead Logging (WAL), full synchronous commits, bounded cache/journal settings, a strict schema fingerprint, executable digest/ordinal/count constraints, and one active-publication pointer.
- Normalized revision tables own identities, immutable version/digest binding, bilingual copy, pillars, agents, workflows, nodes, dependencies, capability/configuration counts, publication ordering, and archive-response counters.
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
- Root-trusted rollback snapshots, Caddy/unit/activator copies, and state markers live under a separate root-only directory outside the web service's writable boundary. Failure restores the previous database or recorded database-absent state, prior release pointer, trusted control files, service/timer enablement, and then proves the restored dynamic or one-time legacy static release.
- Pre-activation state is retained for the four newest activations. A hardened daily systemd timer creates consistent snapshots and retains seven daily plus four weekly local copies; each snapshot has a checksum and a SHA-256 inventory of every immutable blob needed to restore it. Off-host replication must copy the snapshot and every inventory-bound blob, verify both at the destination, and pass a real restore drill before production is declared complete. A database-only copy is not a Registry backup.
- Activation, rollback, and scheduled backup serialize through one state-root file lock. The signed activator update remains inside the recoverable transaction; inbox/release/backup pruning occurs after the commit point and is non-fatal cleanup.
- The baseline registry-control executable is built as `bun-linux-x64-baseline` in CI. The Astro module runs under the pinned server Bun runtime.
- Registry import reconstructs canonical package declarations from archive bytes through the shared declaration loader. That path is independent of Task execution and native rendering packages. Executable package-tool introspection is loaded at its actual asynchronous validation call, preserving the same runtime and validation authority.

## Public product contract

- Public mutation endpoints are closed. New Squads enter through repository review, canonical archive generation, CI signing, and transactional import; the server has no publisher identity, namespace ownership, or signing authority.
- Exact archive responses are counted only after the persistent file passes SHA-256/size verification and immediately before a `200` response begins. The value means archive responses, never users, installations, activations, or popularity.
- The detail-page action reports preparing, completed, and failed states through an accessible live region. Download does not install or activate a Squad.
- Public and documentation footers read one 30-day estimated participating-browser total from the same `registry.sqlite3` authority. The numeric Registry schema version remains `1`; the one-time schema-fingerprint upgrade stops the writer, snapshots the old v1 file, rebuilds signed Market facts plus empty visitor/counter state in a same-directory sibling, and atomically replaces the same database path. It has no version 2, compatibility reader, fallback or second database. Reading sets no cookie. A browser enters the estimate only after explicit activation; the service stores only a SHA-256 digest of a random host-only token, never Internet Protocol (IP), User-Agent, path history or fingerprint inputs. Participation can be withdrawn idempotently, bounded cleanup runs inside the existing backup command before snapshots, and the visible copy never calls the estimate people, accounts or devices.
- OcHeader navigation links to Live Web UI (`#webui`), Local Security & Modes (`#horizon`), Live Cases (`#gallery`), Docs, Expert Squads and Blog. The footer systems-overview link reaches the localized `/blog/research/` entry; its interactive HTML reader and synchronized PDF are self-contained static website assets under `/papers/self-authored-paper/`. Website builds and downloads do not depend on external manuscript branches. The separate Starlight documentation header/sidebar keep their documentation-specific hierarchy.

## Product entry points

### Read-only run replays

The public workbench lists only reviewed snapshots from `packages/web/src/content/replays/<slug>.json`. Each file produces localized static pages at `/replays/<slug>/` and `/zh-cn/replays/<slug>/`. Without records the catalog emits no pages or links. It is independent of the preset interactive scenarios. The site receives no local database, raw rollout, live session connection, or command endpoint.

The offline `script/prepare-run-replay.ts` command uses the client's session event parser and timeline projection. It writes a local review file under `.scratch/run-replays/`. A replay is a single ordered session with relative times and structured event metrics. Explicitly selected tool identifiers and verbatim text excerpts are optional. Event payloads, attachment bytes, hidden reasoning, raw labels, paths and message identifiers are not copied as fields. Excerpts and human-authored titles can still contain sensitive information. Review them separately before selecting a file for publication. Ordinary signed website deployment publishes only the reviewed site content. This format is for playback only and cannot resume an execution.

- Root `CHANGELOG.md` is the sole authored release-history source. Each dated version contains explicit zh-CN and en-US bodies, both required by the shared util parser alongside normalized compact/numbered beta identities. GitHub publication includes both language sections; `/changelog/` and `/zh-cn/changelog/` select the corresponding body, summary, language and calendar date. Deleted Release history stays source-linked. Changelog edits trigger the signed website workflow; no separate website history database or copied Markdown authority exists.

- Public and documentation pages use one `LocaleBoot` and one `opencorvus.public-locale` preference. Explicit page URLs establish the language; only the root homepage applies the saved/browser preference before first paint. The existing Starlight language selector opens the same document in the chosen language, whose head records that choice before a return to the homepage. Language selection has no separate documentation preference or theme policy.

- Documentation code frames load their terminal title and copy feedback from the existing website i18n catalogs. The Starlight dependency patch distinguishes filesystem document URLs from HTTP route URLs in its locale callback; filesystem documents use the existing collection-path resolver, including Windows paths.

- Both homepage locales position OpenCorvus as a local, data-safe work and coding assistant built for both short-horizon and long-horizon tasks: the hero/CLI stage (`#download`), an interactive embedded OpenCorvus `v0.2` Web UI immediately beneath the hero (`#webui`, `OcEmbeddedWorkbench.astro` backed by short- and long-horizon work/coding scenarios in `src/content/embedded-webui.ts`), local security and dual-horizon capability pillars (`#horizon`), verifiable multi-domain case deliverables (`#gallery`), category positioning (`#why-opencorvus`), and concise quickstart (`#start`). `landing-copy.ts` supplies shared visual copy.
  The gallery contains the collaboration graphs. `execution-graph.ts` and `execution-copy.ts`
  own its nodes, labels, branching, joins and correction loops, shared with README artwork.
  Roles and repair themes are recorded; workflow edges are illustrative and repair origins do
  not attribute events. It is not a runtime projection or measured execution timeline.
- The tank-game case links to localized documentation and selected, sanitized evidence excerpts.
  The current story states human intervention and unresolved fidelity/test-evidence limits.
- `OcLanding.astro` owns the manifest-bound download control, including viewport-aware placement
  and the full-control outside-click boundary. `brand:assets` produces supporting bilingual SVGs
  and the original logo/gradient social preview. Blog and documentation composition views share
  the same copy and catalog projection. The unused homepage featured-squad projection is removed.
- Detailed editorial content has one Markdown source in `src/content/blog/{root,zh-cn}`. The
  build-time `blog` collection validates locale, key, category, order and optional visual kind.
  `/blog/` and `/zh-cn/blog/` group cases, mechanisms, research and practice; article routes
  are statically generated and counterpart language links use the same key. Blog content does
  not participate in Registry publication or change its persistence/API contract.

The homepage uses `OcCaseGallery.astro` for task inputs, model identities, directed collaboration diagrams and artifact links. Case data lives in `src/content/case-gallery.ts`; graph rendering lives in `src/lib/case-gallery-graph.ts`, reusing the shared tank renderer. The gallery replaces the homepage video and duplicate standalone tank graph.

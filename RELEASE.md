# Release Flow

This repository has one canonical release flow.

For the full package-script and artifact-shape map, see [docs/packaging.md](/docs/packaging.md).

## Source Of Truth

- Release version source of truth: [packages/opencorvus/package.json](/packages/opencorvus/package.json).
- `script/sync-version.ts` owns the explicit OpenCorvus release-family target registry. It synchronizes eight JavaScript package manifests (channel-config, channel-runtime, opencorvus, overlay, plugin, sdk/js, transport-protocol and util), two Cargo manifests (process-supervisor and overlay/src-tauri), the Tauri configuration and the corresponding Bun and Cargo lock entries.
- `packages/web` keeps its independent documentation-site version and is not a release-family target.
- Bump the Expert Squad manifest version before changing package-owned files or intrinsic facts, including agent definitions and workflow topology. The registry enforces one immutable package revision for each namespace, identifier and version.
- Website translations, localized descriptions and display labels belong to a publication. Republish reviewed localization changes against the same revision without a version bump when the package digest and intrinsic facts are unchanged. A repacked archive can have a different byte length and digest for that revision. Each publication binds its own archive descriptor.

Use:

```bash
bun run version:bump 0.0.23beta
```

`version:bump` accepts compact product input such as `0.0.8beta` and canonical SemVer input such as `v0.0.8-beta`. Stored package/native metadata is always canonical SemVer (`0.0.8-beta`), while Overlay derives the compact label (`v0.0.8beta`) from the same value.

Validate:

```bash
bun run version:check
```

## Changelog

- [CHANGELOG.md](/CHANGELOG.md) is the single authored version history from `0.0.35beta` onward, including deleted Release pages and numbered beta attempts. The initial entry describes the complete baseline feature set; subsequent entries describe their version changes and link to exact historical source evidence.
- Record user-visible work under `未发布` as it lands. Every dated version contains explicit `### zh-CN` and `### en-US` sections in this same file, with localized category headings at level four. Both languages must contain authored notes; a missing language is a publication error. Keep version, date, sources and release status identical across translations.
- Before dispatching a release, move the accumulated entries into a dated compact product version such as `0.0.36beta - YYYY-MM-DD`, then leave a new empty `未发布` section.
- Keep compact product versions in the changelog; package and native metadata continue to use canonical SemVer such as `0.0.36-beta`.
- Every version must have dated written notes before local, tag or manual release admission. The canonical publication owner copies those exact notes into the GitHub Release body with its ownership receipt and verifies them before publication. Automatic compare-link notes are retired.
- The website's `/changelog/` and `/zh-cn/changelog/` history/detail pages select the corresponding language from this same file at build time. The app selects details, summaries, search content and links from its current interface language. GitHub publication includes both sections and separate language links. Changelog changes trigger the existing signed website deployment. GitHub and website publication are both required release deliverables; a repository-only entry does not complete a new release.
- Historical notes survive Release/installer removal. Backfill each version newest to oldest in an individually reviewable commit; update retained Release bodies without changing their source, assets or publication state. Historical entries link to source when the original Release is unavailable.

Before dispatch, run `bun ./packages/web/script/generate-platform-facts.ts --check` and `bun ./packages/web/script/generate-public-market.ts --check`. After changing a shipped Expert Squad, regenerate its distribution metadata with `bun ./packages/web/script/generate-expert-squad-distribution.ts --metadata-only` in an environment without deployment trust roots. Review the generated changes and repeat both checks before claiming a version tag.

## Canonical CI Workflow

- Canonical workflow: `.github/workflows/build.yml`
- Trigger sources:
  - tag push `v*`
  - manual dispatch requires both `version` and `expected_source_sha`. Supply the full commit SHA of the reviewed, pushed source for that version. A manual dispatch always resolves the supplied version. When selecting a release tag, its name must equal `v` followed by that canonical version. For example, `0.3.12beta` matches `v0.3.12-beta`. A mismatch stops preparation before release identity verification, even when the tag points to the requested commit.

Version inputs accept compact prerelease and canonical SemVer forms, but stored repo versions are normalized to canonical SemVer. The tag-triggered GitHub release workflow still listens to `v*` tags.

The workflow does all of the following in one pipeline:

1. Verify release-family versions, the exact source, the frozen dependency graph, and the generated website facts and Market metadata
2. Claim the immutable tag and exact workflow-run/source-owned draft before native compilation
3. Run the native GUI installer matrix on Linux / Linux ARM64 / macOS ARM64 / macOS x64 / Windows x64
4. Run the native command-line interface (CLI) archive matrix on the same five hosts
5. Validate and stage GUI installers and CLI archives with `LICENSE`, `THIRD_PARTY_NOTICES.md`, and `SHA256SUMS`
6. Reverify both owners and upload the verified files to the draft GitHub Release
7. Publish the draft only after every independent Release asset uploads successfully
8. Settle the applicable [desktop update channels](docs/packaging.md#signed-desktop-update-channels), dispatch the website deployment and await the exact returned workflow run ID
9. Require native publication, updater settlement, website activation, public readback and the final aggregate result to complete within the original 60-minute run budget

Early admission leaves an exact tag and empty draft if native compilation later
fails. Re-run the complete failed-job set in the same workflow run with
`gh run rerun <run-id> --failed` to retain that ownership, restart the independent
deadline watcher and aggregate result, and reuse successful platform artifacts.
Job-only reruns leave the completed deadline observer stopped and are not the
supported release retry procedure. A new workflow run cannot adopt another
run's draft. Publication admission failure stops the native matrix; network or
service failures later in the run still require retry. The release inventory
uses the draft-inclusive GraphQL `repository.releases` connection, with one
request per bounded cursor page, and remains the sole draft lookup authority.
It checks all pages for duplicate tags and binds the exact workflow run, source,
notes and publication state before mutation. REST Release lists can omit pending
drafts; they do not determine draft ownership.

`build-overlays.yml` is debug-only and is not the canonical release path.
Both workflows call `package-overlay.yml`. Linux rows compile once, then generate
DEB, RPM and AppImage in independently retryable parallel jobs. Their retained
compile/format artifacts feed a complete-row validation job; public publication
still requires every format, signature and native platform. Retry the failed-job
set within the same run to reuse successful compilation and format artifacts. See the
[transfer and retry contract](docs/packaging.md#ci-transfer-artifacts-and-public-release-assets).

Native publication, the desktop update channel and website deployment are one automatic release scope for tag pushes, manual dispatch and the local release command. The website workflow retains its own signing-version counter and main-only production environment; its checkout verifies the exact release tag/source and parent run. The native workflow waits on the workflow ID returned by GitHub's 2026-03-10 dispatch API, so deployment failure fails the combined release. A same-run publication retry still executes website deployment even when the update channel is already current.

`script/release-automation.ts` owns a 60-minute deadline measured from the original native workflow `created_at`. Queue time, retries and delegated website time share that budget; reruns do not reset it. Both workflows have deadline watchers and explicit final-result jobs, and publication/deployment boundaries recheck remaining time. Deadline watchers and long native compile/package jobs have 61-minute infrastructure ceilings so the shared policy can cancel an expired run itself. An expired run is cancelled and remains failed, with completed artifacts retained where their jobs already uploaded them. Deadline enforcement is not proof of performance: an actual successful native-plus-website run must record its elapsed time below the limit.

Once an observer has read the original deadline, GitHub HTTP 500, 502, 503 and 504 responses to status reads defer observation until the next poll within that deadline. Dispatch and cancellation writes retain their single-attempt behavior.

### Desktop update delivery

Stable releases can advance both desktop feeds. Beta releases can advance
only the beta feed. Each feed retains the highest eligible semantic version.
The existing workflow-wide publication queue covers both feeds, including
the interval between uploads. Re-running a failed publication rechecks both
manifests using the original versioned asset. The workflow derives the
audience from the release version. Installing a stable build moves a beta
user to stable-only updates.

### Unattended handoff

Preparation ends with reviewed fixes, aligned versions/changelog and a pushed immutable source. After `script/release` returns the GitHub workflow run URL, GitHub Actions owns the complete release; Codex and the initiating computer can be closed. Native first-run checks, installer/signature validation, Release publication, desktop update settlement, website dispatch, public readback and the final result run automatically with the existing configured credentials and production environment policy. An agent's later polling, downloaded-package checks or screenshots are supplemental review, not required release steps.

The workflow reports success only when all required stages succeed. A failed stage or expired budget ends the attempt with a visible failure/cancellation and retained available diagnostics; it does not wait for an agent to approve or complete another step. Automatic execution is not a promise that runner availability, networks, credentials or deployment services will always succeed. Repairing such a failure and deliberately starting an authorized retry remains a separate operator decision; it never rewrites the source or resets the original run's clock. Repository administrators must keep the existing credentials available and avoid adding a manual environment approval if unattended publication is required.

Generated binaries are never committed to a distribution branch. GitHub rejects
individual Git objects larger than 100 MB, while current native installers and
portable runtimes exceed that boundary. GitHub Releases is the single binary
distribution authority.

The portable CLI matrix is a canonical release input. The Linux remote-service
bundle remains an explicit operational command with a separate artifact shape;
see [docs/packaging.md](/docs/packaging.md).

## Public Downloads

- Latest release: <https://github.com/yangheng95/opencorvus/releases/latest>
- All releases: <https://github.com/yangheng95/opencorvus/releases>

The matrix first uploads temporary GitHub Actions artifacts per platform.
Canonical GUI transfer includes the validated installer formats and updater
signatures through the shared asset contract, with complete-row validation before
upload and after download; CLI transfer includes the validated archives and qualification
receipts. Debug GUI transfer retains the complete staging directory. A displayed
artifact size still aggregates multiple files rather than one installer.

For a real release, `publish-release-assets` downloads those temporary
artifacts, validates and flattens the installer files with
`script/stage-release-upload-assets.ts`, adds the repository license and
third-party notices, then generates `SHA256SUMS` over the complete upload set.
It passes every file separately to `gh release upload`. The GitHub Release page therefore exposes portable CLI archives, MSI, Nullsoft
Scriptable Install System (NSIS) setup, Disk Image (DMG), AppImage, Debian
package (DEB), Red Hat Package Manager (RPM), and macOS application archives as
independent downloads. The temporary row artifact is never the public download
contract.

| Platform            | Recommended download                                                                 |
| ------------------- | ------------------------------------------------------------------------------------ |
| Windows x64         | `OpenCorvus_<version>_x64-setup.exe`, or `.msi` for managed installation             |
| macOS Apple silicon | `OpenCorvus_<version>_aarch64.dmg`                                                   |
| macOS Intel         | `OpenCorvus_<version>_x64.dmg`                                                       |
| Linux x64           | `OpenCorvus_<version>_amd64.AppImage`, `.deb`, or `.rpm` for the target distribution |
| Linux ARM64         | `OpenCorvus_<version>_aarch64.AppImage`, `_arm64.deb`, or `.aarch64.rpm`             |

Every platform row also publishes `opencorvus-<platform>.tar.gz`; x64 rows add
`opencorvus-<platform>-baseline.tar.gz` for processors without Advanced Vector
Extensions 2 (AVX2).

## Local Release Command

Use:

```bash
./script/release 0.0.1
./script/release v0.0.1
```

What it does:

1. Normalizes the explicit version and requires a clean tracked worktree/index on a named branch with a remote upstream
2. Fetches that upstream, requires the local `HEAD` to be its exact commit, and runs the read-only `bun ./script/sync-version.ts <version> --check`
3. Resolves the upstream's exact GitHub repository and remote merge branch, then dispatches `.github/workflows/build.yml` with both `--repo <owner/repository>` and `--ref <remote-branch>` plus the verified `expected_source_sha=<HEAD>` fence

Version generation remains an explicit preparation step through `bun run version:bump <version>` followed by review, commit and push. The workflow rejects a manual dispatch if its checkout no longer equals `expected_source_sha`; the dispatcher never writes version projections or chooses a newer semantic version on the operator's behalf.

## Local Overlay Build

For a distributable desktop installer, run the native matrix row on each supported host from the repository root.

```bash
bun run package:gui-installer-matrix
```

The matrix builds the release resources and backend, invokes `packages/overlay/script/build.ts` and validates the installers under `packages/overlay/dist-artifacts/<platform>/`.

For frontend assets and the renderer surface check, run `bun run --cwd packages/overlay build`. For a local development host with the embedded server and no installer bundle, run `bun run build:overlay`.

## Local pre-push checks

For each distinct pushed commit tip, `.husky/pre-push` loads the release mutation policy and snapshot runner from that commit. The release mutation check reads the specified tree directly.

The runner extracts the tip with `git archive` into a temporary directory. It checks the installed Bun version against that snapshot’s `packageManager` and runs `api:routes-check`, `docs:check`, type checking, control lease ownership, architecture index, package and module topology, website boundary generation and version consistency from the same directory. The route inventory and generated application programming interface (API) references use the archived scripts and inputs. The snapshot links the checkout’s installed root and workspace `node_modules` directories. Results therefore depend on the local dependency installation.

Finally, the hook passes the proposed ref updates and remote name to `script/secret-scan.ts` for the pre-push secret scan.

## Required CI Guards

- In `.github/workflows/test.yml`, only `scope == 'code'` runs `bun ./script/sync-version.ts --check` and verifies the generated repository fixed point. Version drift between overlay and opencorvus fails this check.
- Documentation-only pushes run the documentation checks and architecture index check under the docs scope, along with the independent dependency audit.
- The release workflow runs the installer matrix to validate GUI asset names, installer bundles and signed updater artifacts for each platform.

```bash
bun ./script/check-release-assets.ts overlay --dir "$output" --platform "$platform" --version "$version" --require-bundle --require-updater
```

## Release Expectations

Successful release means:

- GUI executable and installer bundles exist for every supported platform
- CLI runtime archives exist for every supported platform, including baseline x64 variants
- `SHA256SUMS`, `LICENSE`, and `THIRD_PARTY_NOTICES.md` are attached to the release
- Overlay launches bundled `opencorvus`
- Overlay reaches `online`
- Overlay and opencorvus versions are aligned in repo metadata

The canonical workflow performs portable CLI acceptance with
`bun run package:binary-matrix` on each supported native host. Linux
remote-service bundle acceptance remains separate under
`bun run package:linux-binary`.

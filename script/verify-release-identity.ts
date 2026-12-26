#!/usr/bin/env bun
import { NodeProcess } from "../packages/util/src/process-node"
import { readFileSync } from "node:fs"
import { parseChangelog, requireReleaseNotes, renderReleaseNotes } from "../packages/util/src/changelog"

export type GitHubApiResult = {
  exitCode: number
  stdout: string
  stderr: string
}

export type GitHubApiRequest = (args: string[]) => Promise<GitHubApiResult>

export type ReleaseIdentityMode = "probe" | "claim" | "verify-owned"

export type ReleasePublicationMode = "claim-publication" | "verify-publication" | "settle-publication"

export type ReleaseIdentityVerification =
  | { kind: "available"; tag: string; sourceSHA: string }
  | { kind: "claimed"; tag: string; sourceSHA: string }
  | { kind: "owned"; tag: string; sourceSHA: string }

export class ReleaseIdentityError extends Error {
  constructor(
    readonly code:
      | "github_api_failure"
      | "release_tag_missing_for_tag_push"
      | "release_tag_missing_for_publication"
      | "release_tag_invalid_target"
      | "release_tag_source_mismatch"
      | "release_expected_source_missing"
      | "release_expected_source_mismatch",
    message: string,
    readonly status?: number,
  ) {
    super(message)
    this.name = "ReleaseIdentityError"
  }
}

export class ReleasePublicationError extends Error {
  constructor(
    readonly code:
      | "release_publication_invalid"
      | "release_publication_missing"
      | "release_publication_not_draft"
      | "release_publication_prerelease_mismatch"
      | "release_publication_owner_mismatch",
    message: string,
    readonly status?: number,
  ) {
    super(message)
    this.name = "ReleasePublicationError"
  }
}

type ReleaseIdentityInput = {
  repository: string
  version: string
  sourceSHA: string
  eventName: string
}

type ReleasePublicationInput = {
  repository: string
  version: string
  sourceSHA: string
  runID: string
  prerelease: boolean
  notes: string
}

export type ReleasePublicationOwnership = {
  kind: "publication-claimed" | "publication-owned" | "publication-settled"
  tag: string
  sourceSHA: string
  runID: string
}

type ReleasePublicationRecord = ReleasePublicationOwnership & {
  releaseID: number
  draft: boolean
  prerelease: boolean
}

async function runGitHubApi(args: string[]): Promise<GitHubApiResult> {
  const result = await NodeProcess.run({
    command: { executable: "gh", args },
    deadlineAt: Date.now() + 60_000,
    maxOutputBytes: 8 * 1024 * 1024,
    windowsHide: true,
    nothrow: true,
  })
  const decoder = new TextDecoder()
  return {
    exitCode: result.receipt.exitCode ?? 1,
    stdout: decoder.decode(result.stdout),
    stderr: decoder.decode(result.stderr),
  }
}

function httpStatus(result: GitHubApiResult): number | undefined {
  // --include writes an HTTP status line; ordinary `gh api` failures report
  // the same status in stderr as `gh: ... (HTTP 503)`.
  const match = `${result.stdout}\n${result.stderr}`.match(/(?:^HTTP\/\S+\s+(\d{3})\b|\(HTTP (\d{3})\))/m)
  return match ? Number(match[1] ?? match[2]) : undefined
}

function apiFailure(endpoint: string, result: GitHubApiResult): ReleaseIdentityError {
  const status = httpStatus(result)
  return new ReleaseIdentityError(
    "github_api_failure",
    `GitHub API could not verify ${endpoint} (status=${status ?? "unavailable"}, exit=${result.exitCode})`,
    status,
  )
}

async function readObject(endpoint: string, request: GitHubApiRequest): Promise<{ type: string; sha: string }> {
  const result = await request(["api", endpoint, "--jq", '.object.type + " " + .object.sha'])
  if (result.exitCode !== 0) throw apiFailure(endpoint, result)
  const match = result.stdout.trim().match(/^([a-z]+) ([0-9a-f]{40,64})$/)
  if (!match) {
    throw new ReleaseIdentityError(
      "github_api_failure",
      `GitHub API returned an invalid Git object for ${endpoint}`,
      httpStatus(result),
    )
  }
  return { type: match[1]!, sha: match[2]! }
}

async function resolveOwnedIdentity(
  input: ReleaseIdentityInput,
  request: GitHubApiRequest,
  missingCode: "release_tag_missing_for_tag_push" | "release_tag_missing_for_publication" | undefined,
): Promise<ReleaseIdentityVerification> {
  const tag = `v${input.version}`
  const refEndpoint = `repos/${input.repository}/git/ref/tags/${tag}`
  const probe = await request(["api", "--include", "--silent", refEndpoint])
  const status = httpStatus(probe)

  if (probe.exitCode !== 0) {
    if (status === 404) {
      if (!missingCode) return { kind: "available", tag, sourceSHA: input.sourceSHA }
      const label = missingCode === "release_tag_missing_for_tag_push" ? "Tag-triggered" : "Publication"
      throw new ReleaseIdentityError(
        missingCode,
        `${label} release identity ${tag} is missing from ${input.repository}`,
        status,
      )
    }
    throw apiFailure(refEndpoint, probe)
  }
  if (status !== 200) throw apiFailure(refEndpoint, probe)

  let object = await readObject(refEndpoint, request)
  const visitedTags = new Set<string>()
  while (object.type === "tag") {
    if (visitedTags.has(object.sha)) {
      throw new ReleaseIdentityError("release_tag_invalid_target", `Release identity ${tag} contains a tag cycle`)
    }
    visitedTags.add(object.sha)
    object = await readObject(`repos/${input.repository}/git/tags/${object.sha}`, request)
  }
  if (object.type !== "commit") {
    throw new ReleaseIdentityError(
      "release_tag_invalid_target",
      `Release identity ${tag} resolves to ${object.type}, not a commit`,
    )
  }
  if (object.sha !== input.sourceSHA) {
    throw new ReleaseIdentityError(
      "release_tag_source_mismatch",
      `Release identity ${tag} resolves to ${object.sha}, but the build source is ${input.sourceSHA}`,
    )
  }
  return { kind: "owned", tag, sourceSHA: input.sourceSHA }
}

export async function enforceReleaseIdentity(
  mode: ReleaseIdentityMode,
  input: ReleaseIdentityInput,
  request: GitHubApiRequest = runGitHubApi,
): Promise<ReleaseIdentityVerification> {
  if (mode === "probe") {
    return resolveOwnedIdentity(
      input,
      request,
      input.eventName === "workflow_dispatch" ? undefined : "release_tag_missing_for_tag_push",
    )
  }

  if (mode === "verify-owned" || input.eventName !== "workflow_dispatch") {
    return resolveOwnedIdentity(
      input,
      request,
      mode === "verify-owned" ? "release_tag_missing_for_publication" : "release_tag_missing_for_tag_push",
    )
  }

  const tag = `v${input.version}`
  const endpoint = `repos/${input.repository}/git/refs`
  const claim = await request([
    "api",
    "--method",
    "POST",
    "--include",
    "--silent",
    endpoint,
    "-f",
    `ref=refs/tags/${tag}`,
    "-f",
    `sha=${input.sourceSHA}`,
  ])
  const status = httpStatus(claim)
  if (status !== 201 && status !== 409 && status !== 422) throw apiFailure(endpoint, claim)

  // A failed create can mean a concurrent run won the ref race. Only the canonical reread decides
  // whether that terminal state is safe; a validation response alone never grants ownership.
  const owned = await resolveOwnedIdentity(input, request, "release_tag_missing_for_publication")
  return status === 201 ? { ...owned, kind: "claimed" } : owned
}

export async function verifyReleaseIdentity(
  input: ReleaseIdentityInput,
  request: GitHubApiRequest = runGitHubApi,
): Promise<ReleaseIdentityVerification> {
  return enforceReleaseIdentity("probe", input, request)
}

export function verifyExpectedReleaseSource(input: {
  eventName: string
  sourceSHA: string
  expectedSourceSHA?: string
}): string {
  if (input.eventName !== "workflow_dispatch") return input.sourceSHA
  if (!input.expectedSourceSHA?.match(/^[0-9a-f]{40,64}$/)) {
    throw new ReleaseIdentityError(
      "release_expected_source_missing",
      "Manual release dispatch requires one canonical expected source SHA",
    )
  }
  if (input.expectedSourceSHA !== input.sourceSHA) {
    throw new ReleaseIdentityError(
      "release_expected_source_mismatch",
      `Manual release expected source ${input.expectedSourceSHA}, but the workflow checked out ${input.sourceSHA}`,
    )
  }
  return input.sourceSHA
}

function publicationReceipt(input: ReleasePublicationInput): string {
  return `<!-- opencorvus-release-owner-v1 run-id=${input.runID} source-sha=${input.sourceSHA} -->`
}

const PUBLICATION_INVENTORY_QUERY = `query ReleasePublicationInventory($owner: String!, $name: String!, $after: String) {
  repository(owner: $owner, name: $name) {
    releases(first: 100, after: $after, orderBy: {field: CREATED_AT, direction: DESC}) {
      nodes { id: databaseId tag_name: tagName draft: isDraft prerelease: isPrerelease body: description }
      pageInfo { hasNextPage endCursor }
    }
  }
}`

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

async function readPublicationOwner(
  input: ReleasePublicationInput,
  request: GitHubApiRequest,
): Promise<ReleasePublicationRecord> {
  const tag = `v${input.version}`
  const [owner, name, extra] = input.repository.split("/")
  if (!owner || !name || extra !== undefined) {
    throw new ReleasePublicationError("release_publication_invalid", "Release repository must identify one owner/name")
  }
  let release: unknown
  let inventoryComplete = false
  let after: string | undefined
  const cursors = new Set<string>()
  for (let page = 1; page <= 100; page++) {
    const endpoint = `GraphQL release inventory for ${input.repository}, page ${page}`
    // The inclusive connection is the sole discovery authority for both pending
    // drafts and public Releases. REST listings can omit a newly created draft.
    const args = [
      "api",
      "graphql",
      "-f",
      `query=${PUBLICATION_INVENTORY_QUERY}`,
      "-f",
      `owner=${owner}`,
      "-f",
      `name=${name}`,
    ]
    if (after !== undefined) args.push("-f", `after=${after}`)
    const read = await request(args)
    if (read.exitCode !== 0) throw apiFailure(endpoint, read)
    let inventory: unknown
    try {
      inventory = JSON.parse(read.stdout)
    } catch {
      throw new ReleasePublicationError(
        "release_publication_invalid",
        `Release inventory page ${page} returned invalid JSON`,
      )
    }
    if (
      !isRecord(inventory) ||
      (inventory.errors !== undefined && (!Array.isArray(inventory.errors) || inventory.errors.length > 0)) ||
      !isRecord(inventory.data) ||
      !isRecord(inventory.data.repository) ||
      !isRecord(inventory.data.repository.releases)
    ) {
      throw new ReleasePublicationError(
        "release_publication_invalid",
        `Release inventory page ${page} returned an invalid GraphQL authority record`,
      )
    }
    const connection = inventory.data.repository.releases
    if (
      !Array.isArray(connection.nodes) ||
      !isRecord(connection.pageInfo) ||
      typeof connection.pageInfo.hasNextPage !== "boolean" ||
      !(
        connection.pageInfo.endCursor === null ||
        (typeof connection.pageInfo.endCursor === "string" && connection.pageInfo.endCursor.length > 0)
      )
    ) {
      throw new ReleasePublicationError(
        "release_publication_invalid",
        `Release inventory page ${page} has invalid nodes or pagination`,
      )
    }
    const matches = connection.nodes.filter(
      (candidate) => typeof candidate === "object" && candidate !== null && candidate.tag_name === tag,
    )
    if (matches.length > 1 || (matches.length === 1 && release !== undefined)) {
      throw new ReleasePublicationError(
        "release_publication_invalid",
        `Release inventory contains more than one publication for ${tag}`,
      )
    }
    if (matches.length === 1) release = matches[0]
    if (!connection.pageInfo.hasNextPage) {
      inventoryComplete = true
      break
    }
    const next = connection.pageInfo.endCursor
    if (typeof next !== "string" || cursors.has(next)) {
      throw new ReleasePublicationError(
        "release_publication_invalid",
        `Release inventory page ${page} repeated or omitted its pagination cursor`,
      )
    }
    cursors.add(next)
    after = next
  }
  if (!inventoryComplete) {
    throw new ReleasePublicationError(
      "release_publication_invalid",
      `Release inventory exceeded the bounded lookup for ${tag}`,
    )
  }
  if (release === undefined) {
    throw new ReleasePublicationError(
      "release_publication_missing",
      `Release publication ${tag} is missing from ${input.repository}`,
    )
  }
  if (
    typeof release !== "object" ||
    release === null ||
    !("tag_name" in release) ||
    release.tag_name !== tag ||
    !("draft" in release) ||
    typeof release.draft !== "boolean" ||
    !("id" in release) ||
    typeof release.id !== "number" ||
    !Number.isSafeInteger(release.id) ||
    !("prerelease" in release) ||
    typeof release.prerelease !== "boolean" ||
    !("body" in release) ||
    typeof release.body !== "string"
  ) {
    throw new ReleasePublicationError(
      "release_publication_invalid",
      `Release publication ${tag} returned an invalid authority record`,
    )
  }
  const receipts =
    release.body.match(/<!-- opencorvus-release-owner-v1 run-id=\d+ source-sha=[0-9a-f]{40,64} -->/g) ?? []
  const expected = publicationReceipt(input)
  if (receipts.length !== 1 || receipts[0] !== expected) {
    throw new ReleasePublicationError(
      "release_publication_owner_mismatch",
      `Release publication ${tag} is not owned by workflow run ${input.runID} at ${input.sourceSHA}`,
    )
  }
  if (release.body !== `${expected}\n\n${input.notes}`) {
    throw new ReleasePublicationError(
      "release_publication_invalid",
      `Release publication ${tag} differs from its authored release notes`,
    )
  }
  if (release.prerelease !== input.prerelease) {
    throw new ReleasePublicationError(
      "release_publication_prerelease_mismatch",
      `Release publication ${tag} prerelease=${String(release.prerelease)}, expected ${String(input.prerelease)}`,
    )
  }
  return {
    kind: "publication-owned",
    tag,
    sourceSHA: input.sourceSHA,
    runID: input.runID,
    releaseID: release.id,
    draft: release.draft,
    prerelease: release.prerelease,
  }
}

async function verifyDraftPublicationOwner(
  input: ReleasePublicationInput,
  request: GitHubApiRequest,
): Promise<ReleasePublicationOwnership> {
  const record = await readPublicationOwner(input, request)
  if (!record.draft) {
    throw new ReleasePublicationError(
      "release_publication_not_draft",
      `Release publication ${record.tag} is already public and cannot accept asset writes`,
    )
  }
  const { releaseID: _, draft: __, prerelease: ___, ...owned } = record
  return owned
}

export async function enforceReleasePublication(
  mode: ReleasePublicationMode,
  input: ReleasePublicationInput,
  request: GitHubApiRequest = runGitHubApi,
  wait: (milliseconds: number) => Promise<unknown> = Bun.sleep,
): Promise<ReleasePublicationOwnership> {
  if (!input.notes.trim()) {
    throw new ReleasePublicationError(
      "release_publication_invalid",
      `Written release notes are required for ${input.version}`,
    )
  }
  if (mode === "verify-publication") return verifyDraftPublicationOwner(input, request)

  if (mode === "settle-publication") {
    const existing = await readPublicationOwner(input, request)
    if (!existing.draft) {
      return {
        kind: "publication-settled",
        tag: existing.tag,
        sourceSHA: existing.sourceSHA,
        runID: existing.runID,
      }
    }

    const endpoint = `repos/${input.repository}/releases/${existing.releaseID}`
    const transition = await request([
      "api",
      "--method",
      "PATCH",
      "--include",
      "--silent",
      endpoint,
      "-F",
      "draft=false",
      "-F",
      `prerelease=${String(input.prerelease)}`,
    ])
    const settled = await readPublicationOwner(input, request)
    if (!settled.draft) {
      return {
        kind: "publication-settled",
        tag: settled.tag,
        sourceSHA: settled.sourceSHA,
        runID: settled.runID,
      }
    }
    if (transition.exitCode !== 0 || httpStatus(transition) !== 200) throw apiFailure(endpoint, transition)
    throw new ReleasePublicationError(
      "release_publication_invalid",
      `Release publication ${settled.tag} remained a draft after a successful public transition`,
    )
  }

  try {
    return await verifyDraftPublicationOwner(input, request)
  } catch (error) {
    if (!(error instanceof ReleasePublicationError && error.code === "release_publication_missing")) throw error
  }

  const tag = `v${input.version}`
  const endpoint = `repos/${input.repository}/releases`
  const create = await request([
    "api",
    "--method",
    "POST",
    "--include",
    "--silent",
    endpoint,
    "-f",
    `tag_name=${tag}`,
    "-f",
    `name=${tag}`,
    "-f",
    `body=${publicationReceipt(input)}\n\n${input.notes}`,
    "-F",
    "draft=true",
    "-F",
    `prerelease=${String(input.prerelease)}`,
  ])
  const status = httpStatus(create)
  if (!((status === 201 && create.exitCode === 0) || status === 422)) throw apiFailure(endpoint, create)

  // GitHub can accept a draft before its Release inventory exposes it. Retry the same canonical
  // inventory instead of issuing another create. A 422 can also mean a concurrent creator won;
  // only an exact, still-draft owner receipt can turn either response into safe ownership.
  let missing: ReleasePublicationError | undefined
  for (const delay of [0, 250, 500, 1_000, 2_000, 4_000]) {
    if (delay > 0) await wait(delay)
    try {
      const owned = await verifyDraftPublicationOwner(input, request)
      return status === 201 ? { ...owned, kind: "publication-claimed" } : owned
    } catch (error) {
      if (error instanceof ReleasePublicationError && error.code === "release_publication_missing") {
        missing = error
        continue
      }
      throw error
    }
  }
  if (status !== 201) throw apiFailure(endpoint, create)
  throw missing ?? new ReleasePublicationError("release_publication_missing", `Release publication ${tag} is missing`)
}

function requiredEnvironment(name: string): string {
  const value = process.env[name]?.trim()
  if (!value) throw new Error(`Missing required environment variable ${name}`)
  return value
}

function requiredMode(): ReleaseIdentityMode | ReleasePublicationMode {
  const value = requiredEnvironment("IDENTITY_MODE")
  if (
    value === "probe" ||
    value === "claim" ||
    value === "verify-owned" ||
    value === "claim-publication" ||
    value === "verify-publication" ||
    value === "settle-publication"
  )
    return value
  throw new Error(`Invalid IDENTITY_MODE ${value}`)
}

function requiredBoolean(name: string): boolean {
  const value = requiredEnvironment(name)
  if (value === "true") return true
  if (value === "false") return false
  throw new Error(`Invalid boolean environment variable ${name}`)
}

if (import.meta.main) {
  try {
    const mode = requiredMode()
    const repository = requiredEnvironment("GITHUB_REPOSITORY")
    const version = requiredEnvironment("VERSION")
    const sourceSHA = requiredEnvironment("SOURCE_SHA")
    const eventName = requiredEnvironment("EVENT_NAME")
    verifyExpectedReleaseSource({
      eventName,
      sourceSHA,
      expectedSourceSHA: process.env.EXPECTED_SOURCE_SHA?.trim(),
    })
    const result =
      mode === "claim-publication" || mode === "verify-publication" || mode === "settle-publication"
        ? await enforceReleasePublication(mode, {
            repository,
            version,
            sourceSHA,
            runID: requiredEnvironment("RELEASE_RUN_ID"),
            prerelease: requiredBoolean("PRERELEASE"),
            notes: renderReleaseNotes(
              requireReleaseNotes(
                parseChangelog(readFileSync(new URL("../CHANGELOG.md", import.meta.url), "utf8")),
                version,
              ),
            ),
          })
        : await enforceReleaseIdentity(mode, {
            repository,
            version,
            sourceSHA,
            eventName,
          })
    const verb =
      result.kind === "publication-claimed"
        ? "publication was claimed by"
        : result.kind === "publication-settled"
          ? "publication was settled by"
          : result.kind === "publication-owned"
            ? "publication is owned by"
            : result.kind === "available"
              ? "is available for"
              : result.kind === "claimed"
                ? "was claimed by"
                : "is owned by"
    console.log(
      `Release identity ${result.tag} ${verb} ${"runID" in result ? `run ${result.runID} at ` : ""}${result.sourceSHA}`,
    )
  } catch (error) {
    if (error instanceof ReleaseIdentityError || error instanceof ReleasePublicationError)
      console.error(`${error.code}: ${error.message}`)
    else console.error(error instanceof Error ? error.message : String(error))
    process.exit(1)
  }
}

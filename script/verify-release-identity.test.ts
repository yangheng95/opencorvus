import { describe, expect, test } from "bun:test"
import {
  enforceReleaseIdentity,
  enforceReleasePublication,
  ReleaseIdentityError,
  ReleasePublicationError,
  type GitHubApiRequest,
  type GitHubApiResult,
  verifyExpectedReleaseSource,
  verifyReleaseIdentity,
} from "./verify-release-identity"

const sourceSHA = "1".repeat(40)
const tagObjectSHA = "2".repeat(40)
const repository = "owner/repository"
const notes = "## 0.0.57beta - 2026-08-29\n\n### Fixed\n\n- 修复版本发布。"

function responses(...results: GitHubApiResult[]): GitHubApiRequest {
  let index = 0
  return async () => results[index++] ?? { exitCode: 1, stdout: "", stderr: "unexpected request" }
}

function recordingResponses(log: string[][], ...results: GitHubApiResult[]): GitHubApiRequest {
  let index = 0
  return async (args) => {
    log.push(args)
    return results[index++] ?? { exitCode: 1, stdout: "", stderr: "unexpected request" }
  }
}

function response(input: Partial<GitHubApiResult>): GitHubApiResult {
  return { exitCode: 0, stdout: "", stderr: "", ...input }
}

function releaseBody(runID: string, ownerSHA = sourceSHA): string {
  return `<!-- opencorvus-release-owner-v1 run-id=${runID} source-sha=${ownerSHA} -->\n\n${notes}`
}

function publicationRecord(runID: string, draft = true, ownerSHA = sourceSHA, prerelease = true) {
  return {
    id: 5601,
    tag_name: "v0.0.57-beta",
    draft,
    prerelease,
    body: releaseBody(runID, ownerSHA),
  }
}

function inventoryResult(records: unknown[], hasNextPage = false, endCursor: string | null = null): GitHubApiResult {
  return response({
    stdout: JSON.stringify({
      data: {
        repository: {
          releases: {
            nodes: records,
            pageInfo: { hasNextPage, endCursor },
          },
        },
      },
    }),
  })
}

function releaseRecord(runID: string, draft = true, ownerSHA = sourceSHA, prerelease = true): GitHubApiResult {
  return inventoryResult([publicationRecord(runID, draft, ownerSHA, prerelease)])
}

function inventoryVariables(args: string[]) {
  expect(args.slice(0, 2)).toEqual(["api", "graphql"])
  return Object.fromEntries(
    args
      .filter((value) => /^(owner|name|after)=/.test(value))
      .map((value) => {
        const equals = value.indexOf("=")
        return [value.slice(0, equals), value.slice(equals + 1)]
      }),
  )
}

describe("immutable release identity", () => {
  test("maps a draft-inclusive GraphQL inventory to its exact publication owner", async () => {
    await expect(
      enforceReleasePublication(
        "verify-publication",
        { repository, version: "0.0.57-beta", sourceSHA, runID: "1001", prerelease: true, notes },
        responses(inventoryResult([publicationRecord("1001")])),
      ),
    ).resolves.toEqual({ kind: "publication-owned", tag: "v0.0.57-beta", sourceSHA, runID: "1001" })
  })

  test("maps duplicate draft identities to the explicit publication conflict", async () => {
    await expect(
      enforceReleasePublication(
        "verify-publication",
        { repository, version: "0.0.57-beta", sourceSHA, runID: "1001", prerelease: true, notes },
        responses(inventoryResult([publicationRecord("1001"), { ...publicationRecord("1001"), id: 5602 }])),
      ),
    ).rejects.toMatchObject({
      code: "release_publication_invalid",
      message: "Release inventory contains more than one publication for v0.0.57-beta",
    })
  })

  test.each([
    { nodes: [], pageInfo: { hasNextPage: true, endCursor: null } },
    { nodes: [], pageInfo: { hasNextPage: "true", endCursor: "next" } },
  ])("maps malformed GraphQL pagination to the publication integrity error: %j", async (releases) => {
    await expect(
      enforceReleasePublication(
        "verify-publication",
        { repository, version: "0.0.57-beta", sourceSHA, runID: "1001", prerelease: true, notes },
        responses(response({ stdout: JSON.stringify({ data: { repository: { releases } } }) })),
      ),
    ).rejects.toMatchObject({ code: "release_publication_invalid" })
  })

  test("maps a repeated GraphQL cursor to its explicit second-page integrity error", async () => {
    await expect(
      enforceReleasePublication(
        "verify-publication",
        { repository, version: "0.0.57-beta", sourceSHA, runID: "1001", prerelease: true, notes },
        responses(inventoryResult([], true, "next"), inventoryResult([], true, "next")),
      ),
    ).rejects.toMatchObject({
      code: "release_publication_invalid",
      message: "Release inventory page 2 repeated or omitted its pagination cursor",
    })
  })

  test("maps a GraphQL partial failure to the canonical inventory integrity error", async () => {
    const payload = JSON.parse(inventoryResult([publicationRecord("1001")]).stdout)
    payload.errors = [{ message: "Release inventory could not be completed" }]
    await expect(
      enforceReleasePublication(
        "verify-publication",
        { repository, version: "0.0.57-beta", sourceSHA, runID: "1001", prerelease: true, notes },
        responses(response({ stdout: JSON.stringify(payload) })),
      ),
    ).rejects.toMatchObject({
      code: "release_publication_invalid",
      message: "Release inventory page 1 returned an invalid GraphQL authority record",
    })
  })

  test("maps empty publication notes to the written-notes error contract", async () => {
    await expect(
      enforceReleasePublication(
        "claim-publication",
        { repository, version: "0.0.57-beta", sourceSHA, runID: "1001", prerelease: true, notes: "" },
        responses(),
      ),
    ).rejects.toMatchObject({
      code: "release_publication_invalid",
      message: "Written release notes are required for 0.0.57-beta",
    })
  })
  test("maps drifted authored notes on the exact draft owner to a publication error", async () => {
    const record = publicationRecord("1001")
    record.body += "\n\n不同的版本说明。"
    await expect(
      enforceReleasePublication(
        "verify-publication",
        { repository, version: "0.0.57-beta", sourceSHA, runID: "1001", prerelease: true, notes },
        responses(inventoryResult([record])),
      ),
    ).rejects.toMatchObject({ code: "release_publication_invalid" })
  })
  test("accepts a lightweight tag owned by the exact build source", async () => {
    await expect(
      verifyReleaseIdentity(
        { repository, version: "0.0.57-beta", sourceSHA, eventName: "push" },
        responses(response({ stdout: "HTTP/2.0 200 OK\n" }), response({ stdout: `commit ${sourceSHA}\n` })),
      ),
    ).resolves.toEqual({ kind: "owned", tag: "v0.0.57-beta", sourceSHA })
  })

  test("peels an annotated tag to the exact build source", async () => {
    await expect(
      verifyReleaseIdentity(
        { repository, version: "0.0.57-beta", sourceSHA, eventName: "push" },
        responses(
          response({ stdout: "HTTP/2.0 200 OK\n" }),
          response({ stdout: `tag ${tagObjectSHA}\n` }),
          response({ stdout: `commit ${sourceSHA}\n` }),
        ),
      ),
    ).resolves.toEqual({ kind: "owned", tag: "v0.0.57-beta", sourceSHA })
  })

  test("maps a workflow dispatch 404 to one available immutable identity", async () => {
    await expect(
      verifyReleaseIdentity(
        { repository, version: "0.0.57-beta", sourceSHA, eventName: "workflow_dispatch" },
        responses(response({ exitCode: 1, stdout: "HTTP/2.0 404 Not Found\n" })),
      ),
    ).resolves.toEqual({ kind: "available", tag: "v0.0.57-beta", sourceSHA })
  })

  test("maps a tag-push 404 to the exact missing-identity error contract", async () => {
    await expect(
      verifyReleaseIdentity(
        { repository, version: "0.0.57-beta", sourceSHA, eventName: "push" },
        responses(response({ exitCode: 1, stdout: "HTTP/2.0 404 Not Found\n" })),
      ),
    ).rejects.toMatchObject<Partial<ReleaseIdentityError>>({
      code: "release_tag_missing_for_tag_push",
      status: 404,
    })
  })

  test("maps an API outage to the exact fail-closed error contract", async () => {
    await expect(
      verifyReleaseIdentity(
        { repository, version: "0.0.57-beta", sourceSHA, eventName: "workflow_dispatch" },
        responses(response({ exitCode: 1, stderr: "HTTP/2.0 503 Service Unavailable\n" })),
      ),
    ).rejects.toMatchObject<Partial<ReleaseIdentityError>>({ code: "github_api_failure", status: 503 })
  })

  test("atomically admits one source and rejects a concurrent source for the same version", async () => {
    const competingSHA = "3".repeat(40)
    await expect(
      enforceReleaseIdentity(
        "claim",
        { repository, version: "0.0.57-beta", sourceSHA, eventName: "workflow_dispatch" },
        responses(
          response({ stdout: "HTTP/2.0 201 Created\n" }),
          response({ stdout: "HTTP/2.0 200 OK\n" }),
          response({ stdout: `commit ${sourceSHA}\n` }),
        ),
      ),
    ).resolves.toEqual({ kind: "claimed", tag: "v0.0.57-beta", sourceSHA })

    await expect(
      enforceReleaseIdentity(
        "claim",
        { repository, version: "0.0.57-beta", sourceSHA: competingSHA, eventName: "workflow_dispatch" },
        responses(
          response({ exitCode: 1, stdout: "HTTP/2.0 422 Unprocessable Entity\n" }),
          response({ stdout: "HTTP/2.0 200 OK\n" }),
          response({ stdout: `commit ${sourceSHA}\n` }),
        ),
      ),
    ).rejects.toMatchObject<Partial<ReleaseIdentityError>>({ code: "release_tag_source_mismatch" })
  })

  test("converges a concurrent same-source claim on exact ownership", async () => {
    await expect(
      enforceReleaseIdentity(
        "claim",
        { repository, version: "0.0.57-beta", sourceSHA, eventName: "workflow_dispatch" },
        responses(
          response({ exitCode: 1, stdout: "HTTP/2.0 409 Conflict\n" }),
          response({ stdout: "HTTP/2.0 200 OK\n" }),
          response({ stdout: `commit ${sourceSHA}\n` }),
        ),
      ),
    ).resolves.toEqual({ kind: "owned", tag: "v0.0.57-beta", sourceSHA })
  })

  test("requires an owned identity at the publication boundary", async () => {
    await expect(
      enforceReleaseIdentity(
        "verify-owned",
        { repository, version: "0.0.57-beta", sourceSHA, eventName: "workflow_dispatch" },
        responses(response({ exitCode: 1, stdout: "HTTP/2.0 404 Not Found\n" })),
      ),
    ).rejects.toMatchObject<Partial<ReleaseIdentityError>>({
      code: "release_tag_missing_for_publication",
      status: 404,
    })
  })

  test("grants draft write authority to the workflow run that atomically creates the Release", async () => {
    const requests: string[][] = []
    await expect(
      enforceReleasePublication(
        "claim-publication",
        { repository, version: "0.0.57-beta", sourceSHA, runID: "1001", prerelease: true, notes },
        recordingResponses(
          requests,
          inventoryResult([]),
          response({ stdout: "HTTP/2.0 201 Created\n" }),
          releaseRecord("1001"),
        ),
      ),
    ).resolves.toEqual({
      kind: "publication-claimed",
      tag: "v0.0.57-beta",
      sourceSHA,
      runID: "1001",
    })
    expect(inventoryVariables(requests[0]!)).toEqual({ owner: "owner", name: "repository" })
    expect(requests[1]).toEqual([
      "api",
      "--method",
      "POST",
      "--include",
      "--silent",
      `repos/${repository}/releases`,
      "-f",
      "tag_name=v0.0.57-beta",
      "-f",
      "name=v0.0.57-beta",
      "-f",
      `body=${releaseBody("1001")}`,
      "-F",
      "draft=true",
      "-F",
      "prerelease=true",
    ])
    expect(inventoryVariables(requests[2]!)).toEqual({ owner: "owner", name: "repository" })
    expect(requests).toHaveLength(3)
  })

  test("waits for a newly created draft to become visible without creating it twice", async () => {
    const delays: number[] = []
    await expect(
      enforceReleasePublication(
        "claim-publication",
        { repository, version: "0.0.57-beta", sourceSHA, runID: "1001", prerelease: true, notes },
        responses(
          inventoryResult([]),
          response({ stdout: "HTTP/2.0 201 Created\n" }),
          inventoryResult([]),
          releaseRecord("1001"),
        ),
        async (milliseconds) => {
          delays.push(milliseconds)
        },
      ),
    ).resolves.toEqual({
      kind: "publication-claimed",
      tag: "v0.0.57-beta",
      sourceSHA,
      runID: "1001",
    })
    expect(delays).toEqual([250])
  })

  test("converges one 422 publication claim on the exact concurrent owner without creating twice", async () => {
    const requests: string[][] = []
    const delays: number[] = []
    await expect(
      enforceReleasePublication(
        "claim-publication",
        { repository, version: "0.0.57-beta", sourceSHA, runID: "1001", prerelease: true, notes },
        recordingResponses(
          requests,
          inventoryResult([]),
          response({ exitCode: 1, stdout: "HTTP/2.0 422 Unprocessable Entity\n" }),
          inventoryResult([]),
          releaseRecord("1001"),
        ),
        async (milliseconds) => {
          delays.push(milliseconds)
        },
      ),
    ).resolves.toEqual({
      kind: "publication-owned",
      tag: "v0.0.57-beta",
      sourceSHA,
      runID: "1001",
    })
    expect(requests.filter((args) => args.includes("POST"))).toHaveLength(1)
    expect(delays).toEqual([250])
  })

  test("preserves the 422 API failure after bounded inventory visibility is exhausted", async () => {
    const requests: string[][] = []
    const delays: number[] = []
    const missingInventory = [inventoryResult([])]
    await expect(
      enforceReleasePublication(
        "claim-publication",
        { repository, version: "0.0.57-beta", sourceSHA, runID: "1001", prerelease: true, notes },
        recordingResponses(
          requests,
          ...missingInventory,
          response({ exitCode: 1, stdout: "HTTP/2.0 422 Unprocessable Entity\n" }),
          ...missingInventory,
          ...missingInventory,
          ...missingInventory,
          ...missingInventory,
          ...missingInventory,
          ...missingInventory,
        ),
        async (milliseconds) => {
          delays.push(milliseconds)
        },
      ),
    ).rejects.toMatchObject<Partial<ReleasePublicationError>>({ code: "github_api_failure", status: 422 })
    expect(requests.filter((args) => args.includes("POST"))).toHaveLength(1)
    expect(delays).toEqual([250, 500, 1_000, 2_000, 4_000])
  })

  test("rejects a foreign owner that becomes visible after one 422 publication claim", async () => {
    const requests: string[][] = []
    await expect(
      enforceReleasePublication(
        "claim-publication",
        { repository, version: "0.0.57-beta", sourceSHA, runID: "1001", prerelease: true, notes },
        recordingResponses(
          requests,
          inventoryResult([]),
          response({ exitCode: 1, stdout: "HTTP/2.0 422 Unprocessable Entity\n" }),
          releaseRecord("2002"),
        ),
      ),
    ).rejects.toMatchObject<Partial<ReleasePublicationError>>({ code: "release_publication_owner_mismatch" })
    expect(requests.filter((args) => args.includes("POST"))).toHaveLength(1)
  })

  test("maps an absent draft in the canonical release inventory to the missing publication contract", async () => {
    await expect(
      enforceReleasePublication(
        "verify-publication",
        { repository, version: "0.0.57-beta", sourceSHA, runID: "1001", prerelease: true, notes },
        responses(inventoryResult([])),
      ),
    ).rejects.toMatchObject<Partial<ReleasePublicationError>>({ code: "release_publication_missing" })
  })

  test("finds one draft after a full inventory page and rejects the same tag on a later page", async () => {
    const unrelated = Array.from({ length: 100 }, (_, index) => ({ tag_name: `v9.9.${index}-beta` }))
    const requests: string[][] = []
    await expect(
      enforceReleasePublication(
        "verify-publication",
        { repository, version: "0.0.57-beta", sourceSHA, runID: "1001", prerelease: true, notes },
        recordingResponses(requests, inventoryResult(unrelated, true, "next"), releaseRecord("1001")),
      ),
    ).resolves.toEqual({
      kind: "publication-owned",
      tag: "v0.0.57-beta",
      sourceSHA,
      runID: "1001",
    })
    expect(requests.map(inventoryVariables)).toEqual([
      { owner: "owner", name: "repository" },
      { owner: "owner", name: "repository", after: "next" },
    ])

    await expect(
      enforceReleasePublication(
        "verify-publication",
        { repository, version: "0.0.57-beta", sourceSHA, runID: "1001", prerelease: true, notes },
        responses(
          inventoryResult([publicationRecord("1001"), ...unrelated.slice(1)], true, "next"),
          releaseRecord("1001"),
        ),
      ),
    ).rejects.toMatchObject<Partial<ReleasePublicationError>>({ code: "release_publication_invalid" })
  })

  test("maps one failed inventory request to the transport error before draft admission", async () => {
    const requests: string[][] = []
    await expect(
      enforceReleasePublication(
        "claim-publication",
        { repository, version: "0.0.57-beta", sourceSHA, runID: "1001", prerelease: true, notes },
        recordingResponses(requests, response({ exitCode: 1, stderr: "gh: Service Unavailable (HTTP 503)\n" })),
      ),
    ).rejects.toMatchObject<Partial<ReleaseIdentityError>>({ code: "github_api_failure", status: 503 })
    expect(requests.map(inventoryVariables)).toEqual([{ owner: "owner", name: "repository" }])
  })

  test.each(["not json", '{"message":"not an inventory"}'])(
    "maps malformed inventory %s to the exact publication contract error",
    async (body) => {
      const requests: string[][] = []
      await expect(
        enforceReleasePublication(
          "claim-publication",
          { repository, version: "0.0.57-beta", sourceSHA, runID: "1001", prerelease: true, notes },
          recordingResponses(requests, response({ stdout: body })),
        ),
      ).rejects.toMatchObject<Partial<ReleasePublicationError>>({ code: "release_publication_invalid" })
      expect(requests.map(inventoryVariables)).toEqual([{ owner: "owner", name: "repository" }])
    },
  )

  test("lets the same workflow run resume its draft on a later attempt", async () => {
    await expect(
      enforceReleasePublication(
        "claim-publication",
        { repository, version: "0.0.57-beta", sourceSHA, runID: "1001", prerelease: true, notes },
        responses(releaseRecord("1001")),
      ),
    ).resolves.toEqual({
      kind: "publication-owned",
      tag: "v0.0.57-beta",
      sourceSHA,
      runID: "1001",
    })
  })

  test("rejects an interleaved same-source workflow run before it can write the draft", async () => {
    await expect(
      enforceReleasePublication(
        "claim-publication",
        { repository, version: "0.0.57-beta", sourceSHA, runID: "2002", prerelease: true, notes },
        responses(releaseRecord("1001")),
      ),
    ).rejects.toMatchObject<Partial<ReleasePublicationError>>({ code: "release_publication_owner_mismatch" })
  })

  test("rejects every asset writer after the owned Release becomes public", async () => {
    await expect(
      enforceReleasePublication(
        "verify-publication",
        { repository, version: "0.0.57-beta", sourceSHA, runID: "1001", prerelease: true, notes },
        responses(releaseRecord("1001", false)),
      ),
    ).rejects.toMatchObject<Partial<ReleasePublicationError>>({ code: "release_publication_not_draft" })
  })

  test("settles a draft publication and canonically verifies its public terminal receipt", async () => {
    await expect(
      enforceReleasePublication(
        "settle-publication",
        { repository, version: "0.0.57-beta", sourceSHA, runID: "1001", prerelease: true, notes },
        responses(releaseRecord("1001"), response({ stdout: "HTTP/2.0 200 OK\n" }), releaseRecord("1001", false)),
      ),
    ).resolves.toEqual({
      kind: "publication-settled",
      tag: "v0.0.57-beta",
      sourceSHA,
      runID: "1001",
    })
  })

  test("recovers when the public transition response is uncertain but canonical state is public", async () => {
    await expect(
      enforceReleasePublication(
        "settle-publication",
        { repository, version: "0.0.57-beta", sourceSHA, runID: "1001", prerelease: true, notes },
        responses(
          releaseRecord("1001"),
          response({ exitCode: 1, stderr: "connection closed after request" }),
          releaseRecord("1001", false),
        ),
      ),
    ).resolves.toMatchObject({ kind: "publication-settled", runID: "1001" })
  })

  test("resumes post-publication settlement for the exact owning run", async () => {
    await expect(
      enforceReleasePublication(
        "settle-publication",
        { repository, version: "0.0.57-beta", sourceSHA, runID: "1001", prerelease: true, notes },
        responses(releaseRecord("1001", false)),
      ),
    ).resolves.toMatchObject({ kind: "publication-settled", runID: "1001" })
  })

  test("rejects a public terminal record whose prerelease identity drifted", async () => {
    await expect(
      enforceReleasePublication(
        "settle-publication",
        { repository, version: "0.0.57-beta", sourceSHA, runID: "1001", prerelease: true, notes },
        responses(releaseRecord("1001", false, sourceSHA, false)),
      ),
    ).rejects.toMatchObject<Partial<ReleasePublicationError>>({
      code: "release_publication_prerelease_mismatch",
    })
  })

  test("binds manual dispatch to the exact expected source", () => {
    expect(
      verifyExpectedReleaseSource({
        eventName: "workflow_dispatch",
        sourceSHA,
        expectedSourceSHA: sourceSHA,
      }),
    ).toBe(sourceSHA)
    expect(() =>
      verifyExpectedReleaseSource({
        eventName: "workflow_dispatch",
        sourceSHA,
        expectedSourceSHA: "3".repeat(40),
      }),
    ).toThrow(expect.objectContaining({ code: "release_expected_source_mismatch" }))
  })
})

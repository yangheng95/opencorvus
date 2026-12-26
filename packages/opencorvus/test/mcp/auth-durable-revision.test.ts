import { currentTestChildEnvironment } from "../fixture/current-test-child-environment"
import { afterEach, describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { Global } from "../../src/global"
import { McpAuth } from "../../src/mcp/auth"
import { McpOAuthProvider } from "../../src/mcp/oauth-provider"

const AUTH_KEY = "project-durable:remote-server"

async function storePath(): Promise<string> {
  return path.join(Global.Path.data, "mcp-auth.json")
}

afterEach(async () => {
  await fs.rm(await storePath(), { force: true })
})

describe("MCP credential lease generation", () => {
  test("one established lease stays valid across every write of its own flow", async () => {
    const held = await McpAuth.beginCredentialLease(AUTH_KEY)

    // An OAuth exchange is several store writes under one established lease:
    // client registration, the state, the verifier, then the tokens. Every one
    // of them must pass with the generation the flow captured at its start.
    await McpAuth.updateClientInfo(
      AUTH_KEY,
      { issuer: "https://issuer.fixture.test", clientId: "client-1" },
      "https://example.test",
      held,
    )
    await McpAuth.updateOAuthState(AUTH_KEY, "state-1", held)
    await McpAuth.updateCodeVerifier(AUTH_KEY, "verifier-1", held)
    await McpAuth.updateTokens(
      AUTH_KEY,
      { issuer: "https://issuer.fixture.test", accessToken: "token-1" },
      "https://example.test",
      held,
    )
    await McpAuth.clearCodeVerifier(AUTH_KEY, held)

    const entry = await McpAuth.get(AUTH_KEY)
    expect(entry?.tokens?.accessToken).toBe("token-1")
    expect(await McpAuth.revision(AUTH_KEY)).toBe(held)
  })

  test("beginning a new lease refuses the previous holder and admits the new one, in one store write", async () => {
    const first = await McpAuth.beginCredentialLease(AUTH_KEY, "https://example.test")
    await McpAuth.updateTokens(
      AUTH_KEY,
      { issuer: "https://issuer.fixture.test", accessToken: "first" },
      "https://example.test",
      first,
    )

    const second = await McpAuth.beginCredentialLease(AUTH_KEY)
    expect(await McpAuth.revision(AUTH_KEY)).toBe(second)

    await expect(McpAuth.updateCodeVerifier(AUTH_KEY, "stale-flow", first)).rejects.toThrow(
      `MCP auth lease was revoked: ${AUTH_KEY}`,
    )

    await McpAuth.updateCodeVerifier(AUTH_KEY, "current-flow", second)
    expect((await McpAuth.get(AUTH_KEY))?.codeVerifier).toBe("current-flow")
    // The holder's own write did not consume its lease.
    expect(await McpAuth.revision(AUTH_KEY)).toBe(second)
  })

  test("settling one runtime definition preserves its successor lease across another observation", async () => {
    const url = "https://example.test"
    const token = { issuer: "https://issuer.fixture.test", accessToken: "runtime-test-token" }
    const before = { version: 1 as const, digest: "a".repeat(64) }
    const after = { version: 1 as const, digest: "b".repeat(64) }
    const original = await McpAuth.beginCredentialLease(AUTH_KEY, url)
    await McpAuth.updateTokens(AUTH_KEY, token, url, original)
    await McpAuth.updateOAuthState(AUTH_KEY, "original-flow", original)

    expect(await McpAuth.ensureRevision(AUTH_KEY, async () => before)).toBe(original)
    expect(await McpAuth.get(AUTH_KEY)).toMatchObject({
      revision: original,
      runtimeDefinition: before,
      oauthState: "original-flow",
      tokens: token,
    })

    const runtime = { definition: after, isCurrent: async () => true }
    const committed = await McpAuth.invalidate(AUTH_KEY, undefined, runtime)
    expect(committed).toEqual(expect.any(String))
    if (!committed) throw new Error("Expected a committed credential revision")
    expect(await McpAuth.ensureRevision(AUTH_KEY, async () => after)).toBe(committed)
    await expect(McpAuth.updateCodeVerifier(AUTH_KEY, "expired-verifier", original)).rejects.toThrow(
      `MCP auth lease was revoked: ${AUTH_KEY}`,
    )
    const successor = await McpAuth.beginCredentialLease(AUTH_KEY, url, undefined, async () => after)
    await McpAuth.updateOAuthState(AUTH_KEY, "successor-flow", successor)
    expect(await McpAuth.invalidate(AUTH_KEY, undefined, runtime)).toBe(successor)
    await McpAuth.updateCodeVerifier(AUTH_KEY, "successor-verifier", successor)
    expect(await McpAuth.get(AUTH_KEY)).toMatchObject({
      revision: successor,
      runtimeDefinition: after,
      oauthState: "successor-flow",
      codeVerifier: "successor-verifier",
      tokens: token,
      oauthCallbackTerminals: { "original-flow": { outcome: "revoked" } },
    })
  })

  test("a peer's revoke through the shared store is visible to a later reader", async () => {
    const held = await McpAuth.beginCredentialLease(AUTH_KEY, "https://example.test")
    await McpAuth.updateTokens(
      AUTH_KEY,
      { issuer: "https://issuer.fixture.test", accessToken: "first" },
      "https://example.test",
      held,
    )

    // A different backend on the same data root revokes by writing the store
    // directly. Nothing in this process was told; the generation has to come
    // from the file.
    const target = await storePath()
    const peer = JSON.parse(await fs.readFile(target, "utf8")) as Record<string, Record<string, unknown>>
    peer[AUTH_KEY] = { ...peer[AUTH_KEY], revision: "peer-generation" }
    await fs.writeFile(target, JSON.stringify(peer, null, 2))

    expect(await McpAuth.revision(AUTH_KEY)).toBe("peer-generation")
    await expect(McpAuth.updateCodeVerifier(AUTH_KEY, "stale", held)).rejects.toThrow(
      `MCP auth lease was revoked: ${AUTH_KEY}`,
    )
  })

  test("a lease held before removal never matches anything after recreation", async () => {
    const preRemoval = await McpAuth.beginCredentialLease(AUTH_KEY, "https://example.test")
    await McpAuth.updateTokens(
      AUTH_KEY,
      { issuer: "https://issuer.fixture.test", accessToken: "first" },
      "https://example.test",
      preRemoval,
    )

    await McpAuth.remove(AUTH_KEY)
    await McpAuth.stageStaticCredential(AUTH_KEY, "brand-new-secret", "https://example.test", "identity-2")
    await McpAuth.promoteStagedStaticCredential(AUTH_KEY, {
      serverUrl: "https://example.test",
      credentialIdentity: "identity-2",
    })

    await expect(
      McpAuth.updateTokens(
        AUTH_KEY,
        { issuer: "https://issuer.fixture.test", accessToken: "stale" },
        "https://example.test",
        preRemoval,
      ),
    ).rejects.toThrow(`MCP auth lease was revoked: ${AUTH_KEY}`)
    expect((await McpAuth.get(AUTH_KEY))?.staticCredential?.secret).toBe("brand-new-secret")
  })

  test("the empty generation is never a lease: a write presenting it is refused outright", async () => {
    // A recreated entry that no flow has leased reads as the initial
    // generation. A holder presenting that value skipped establishing a lease,
    // and admitting it is what let a value captured before a removal write
    // into a recreated credential.
    await McpAuth.stageStaticCredential(AUTH_KEY, "configured-secret", "https://example.test", "identity-1")
    await McpAuth.promoteStagedStaticCredential(AUTH_KEY, {
      serverUrl: "https://example.test",
      credentialIdentity: "identity-1",
    })
    expect(await McpAuth.revision(AUTH_KEY)).toBe("")

    await expect(
      McpAuth.updateTokens(
        AUTH_KEY,
        { issuer: "https://issuer.fixture.test", accessToken: "stale" },
        "https://example.test",
        "",
      ),
    ).rejects.toThrow(`MCP auth write presented an unestablished lease: ${AUTH_KEY}`)
    expect((await McpAuth.get(AUTH_KEY))?.staticCredential?.secret).toBe("configured-secret")
  })

  test("legacy token admission mints a fence that rejects its refresh writer after removal", async () => {
    const serverUrl = "https://legacy-token.example.test/mcp"
    const credentialIdentity = McpOAuthProvider.credentialIdentity(serverUrl, {
      issuer: "https://issuer.fixture.test",
      clientId: "legacy-client",
    })
    await McpAuth.set(
      AUTH_KEY,
      {
        tokens: { issuer: "https://issuer.fixture.test", accessToken: "legacy-access", refreshToken: "legacy-refresh" },
        clientInfo: { issuer: "https://issuer.fixture.test", clientId: "legacy-client" },
      },
      serverUrl,
      undefined,
      credentialIdentity,
    )
    const admittedRevision = await McpAuth.ensureRevision(AUTH_KEY)
    const capturedRefreshWriter = new McpOAuthProvider(
      "remote-server",
      AUTH_KEY,
      serverUrl,
      { issuer: "https://issuer.fixture.test", clientId: "legacy-client" },
      "connection",
      { generation: "legacy-binding", redirectUrl: "http://127.0.0.1:19876/mcp/oauth/callback" },
      { onRedirect: () => {} },
      admittedRevision,
    )
    await capturedRefreshWriter.tokens()

    await McpAuth.remove(AUTH_KEY)
    const staleRefresh = await capturedRefreshWriter
      .saveTokens({ issuer: "https://issuer.fixture.test", access_token: "stale-refresh-access", token_type: "Bearer" })
      .catch((error) => error)
    expect({
      admittedRevision,
      staleRefresh: staleRefresh instanceof Error ? staleRefresh.message : staleRefresh,
    }).toEqual({
      admittedRevision: expect.any(String),
      staleRefresh: `MCP auth lease was revoked: ${AUTH_KEY}`,
    })
  })

  test("a refresh that read the pending flow's old token cannot overwrite or invalidate its connected token", async () => {
    const serverUrl = "https://refresh-cas.example.test/mcp"
    const credentialIdentity = McpOAuthProvider.credentialIdentity(serverUrl, {
      issuer: "https://issuer.fixture.test",
      clientId: "refresh-client",
    })
    const revision = await McpAuth.beginCredentialLease(AUTH_KEY, serverUrl, credentialIdentity)
    await McpAuth.updateClientInfo(
      AUTH_KEY,
      { issuer: "https://issuer.fixture.test", clientId: "refresh-client" },
      serverUrl,
      revision,
      credentialIdentity,
      "refresh-generation",
      "http://127.0.0.1:19876/mcp/oauth/callback",
    )
    await McpAuth.updateTokens(
      AUTH_KEY,
      { issuer: "https://issuer.fixture.test", accessToken: "old-access", refreshToken: "old-refresh" },
      serverUrl,
      revision,
      credentialIdentity,
    )
    const oauthState = "pending-refresh-cas-state"
    await McpAuth.updateOAuthState(AUTH_KEY, oauthState, revision)
    const staleRefresh = new McpOAuthProvider(
      "remote-server",
      AUTH_KEY,
      serverUrl,
      { issuer: "https://issuer.fixture.test", clientId: "refresh-client" },
      "connection",
      { generation: "refresh-generation", redirectUrl: "http://127.0.0.1:19876/mcp/oauth/callback" },
      { onRedirect: () => {} },
      revision,
    )
    await staleRefresh.clientInformation()
    expect(await staleRefresh.tokens()).toEqual(
      expect.objectContaining({
        issuer: "https://issuer.fixture.test",
        access_token: "old-access",
        refresh_token: "old-refresh",
      }),
    )

    const ownerID = "callback-token-winner"
    expect(await McpAuth.spendOAuthState(AUTH_KEY, oauthState, revision, ownerID, Date.now() + 60_000)).toBe(true)
    await McpAuth.updateTokens(
      AUTH_KEY,
      { issuer: "https://issuer.fixture.test", accessToken: "callback-access", refreshToken: "callback-refresh" },
      serverUrl,
      revision,
      credentialIdentity,
      { oauthState, ownerID },
    )
    await McpAuth.publishOAuthCallbackTerminal(AUTH_KEY, oauthState, "connected", revision, ownerID)

    const staleSave = await staleRefresh
      .saveTokens({ issuer: "https://issuer.fixture.test", access_token: "stale-refresh-access", token_type: "Bearer" })
      .catch((error) => error)
    const staleInvalidation = await staleRefresh.invalidateCredentials("tokens").catch((error) => error)
    const current = await McpAuth.get(AUTH_KEY)
    expect({
      staleSave: staleSave instanceof Error ? staleSave.message : staleSave,
      staleInvalidation: staleInvalidation instanceof Error ? staleInvalidation.message : staleInvalidation,
      tokens: current?.tokens,
      terminal: current?.oauthCallbackTerminals?.[oauthState],
    }).toEqual({
      staleSave: `MCP OAuth refresh input changed before token commit: ${AUTH_KEY}`,
      staleInvalidation: `MCP OAuth credential input changed before invalidation: ${AUTH_KEY}`,
      tokens: expect.objectContaining({
        issuer: "https://issuer.fixture.test",
        accessToken: "callback-access",
        refreshToken: "callback-refresh",
      }),
      terminal: expect.objectContaining({ outcome: "connected" }),
    })
  })
})

test("an interrupted peer refresh remains uncertain until new credential admission", async () => {
  const revision = await McpAuth.beginCredentialLease(AUTH_KEY)
  const tokens = { issuer: "https://issuer.fixture.test", accessToken: "synthetic", refreshToken: "rotating" }
  await McpAuth.updateTokens(AUTH_KEY, tokens, undefined, revision)
  const snapshot = { generation: (await McpAuth.get(AUTH_KEY))!.tokenGeneration, tokens, clientInfo: undefined }
  const peer = Bun.spawn([process.execPath, "-e", `
    import { Global } from "./src/global"
    import { McpAuth } from "./src/mcp/auth"
    await Global.provideRoot(process.env.TEST_ROOT, async () => {
      const key = process.env.TEST_KEY
      const entry = await McpAuth.get(key)
      const claim = await McpAuth.claimRefresh(key, entry.revision, {
        generation: entry.tokenGeneration, tokens: entry.tokens, clientInfo: entry.tokenClientInfo,
      }, 1)
      if (claim.ownerID) process.stdout.write("claimed")
    })
  `], {
    cwd: path.join(import.meta.dir, "../.."),
    env: { ...currentTestChildEnvironment(), TEST_ROOT: Global.Path.root, TEST_KEY: AUTH_KEY },
    stdout: "pipe", stderr: "pipe",
  })
  const [exit, output] = await Promise.all([peer.exited, new Response(peer.stdout).text()])
  expect({ exit, output }).toEqual({ exit: 0, output: "claimed" })
  await expect(McpAuth.claimRefresh(AUTH_KEY, revision, snapshot, 1000)).rejects.toBeInstanceOf(McpAuth.RefreshExchangeUncertainError)
  await McpAuth.updateTokens(AUTH_KEY, { ...tokens, accessToken: "reauthorized" }, undefined, revision)
  const fresh = (await McpAuth.get(AUTH_KEY))!
  expect(await McpAuth.claimRefresh(AUTH_KEY, revision, {
    generation: fresh.tokenGeneration, tokens: fresh.tokens!, clientInfo: fresh.tokenClientInfo,
  }, 1000)).toMatchObject({ ownerID: expect.any(String) })
}, 30_000)

test("an aborted refresh waiter yields its original reason while the owner commits the next generation", async () => {
  const revision = await McpAuth.beginCredentialLease(AUTH_KEY)
  const tokens = { issuer: "https://issuer.fixture.test", accessToken: "first", refreshToken: "rotate" }
  await McpAuth.updateTokens(AUTH_KEY, tokens, undefined, revision)
  const snapshot = { generation: (await McpAuth.get(AUTH_KEY))!.tokenGeneration, tokens, clientInfo: undefined }
  const claim = await McpAuth.claimRefresh(AUTH_KEY, revision, snapshot, 5000)
  if (!("ownerID" in claim)) throw new Error("expected refresh owner")
  const controller = new AbortController()
  const waiter = McpAuth.claimRefresh(AUTH_KEY, revision, snapshot, 5000, controller.signal)
  const reason = new Error("waiter interrupted")
  await Bun.sleep(15)
  controller.abort(reason)
  await expect(waiter).rejects.toBe(reason)
  const next = { ...tokens, accessToken: "second" }
  await McpAuth.updateTokens(AUTH_KEY, next, undefined, revision, undefined, undefined, { ...snapshot, ownerID: claim.ownerID })
  expect(await McpAuth.claimRefresh(AUTH_KEY, revision, snapshot, 5000)).toMatchObject({ committed: { tokens: next } })
})

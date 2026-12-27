import { marketPage } from "../src/lib/market-copy"
import { rejected } from "./rejected"
import { describe, expect, test } from "bun:test"
import {
  createCatalogSignatureMessage,
  PublicationExpired,
  PublicationUnavailable,
  PublicationSuperseded,
  fetchVerifiedArchive,
  matchesDistribution,
  fetchVerifiedExpertSquadBundle,
  resolveVerifiedExpertSquadBundle,
  type ExpertSquadTrustedKey,
} from "../src/lib/expert-squad-publication"

const encoder = new TextEncoder()
const resources = { total: 3, embeddedAlreadyAvailable: 1, bundledMarketImportable: 2 }

async function digest(bytes: Uint8Array) {
  return Buffer.from(await crypto.subtle.digest("SHA-256", bytes)).toString("hex")
}

async function publication() {
  const keyPair = (await crypto.subtle.generateKey("Ed25519", true, ["sign", "verify"])) as CryptoKeyPair
  const keyId = "release-2026-a"
  const publicKeySpkiBase64 = Buffer.from(await crypto.subtle.exportKey("spki", keyPair.publicKey)).toString("base64")
  const trustedKeys: ExpertSquadTrustedKey[] = [{ keyId, publicKeySpkiBase64 }]
  const catalogBytes = encoder.encode(
    `${JSON.stringify({
      protocol: "opencorvus/expert-squad-static-catalog@1",
      resources,
      packages: Array.from({ length: resources.total }, (_, index) => ({
        id: `squad-${index}`,
        disposition:
          index < resources.embeddedAlreadyAvailable ? "embedded_already_available" : "bundled_market_importable",
      })),
    })}\n`,
  )
  const catalogSha256 = await digest(catalogBytes)
  const catalog = {
    path: `/expert-squads/catalogs/${catalogSha256}.json`,
    sha256: catalogSha256,
    bytes: catalogBytes.byteLength,
  }
  const publicationVersion = 7
  const expiresAt = "2030-01-01T00:00:00Z"
  const bundleSha256 = "a".repeat(64)
  const bundle = {
    path: `/expert-squads/bundles/${bundleSha256}/all-expert-squads.zip`,
    sha256: bundleSha256,
    bytes: 1234,
  }
  const message = createCatalogSignatureMessage({
    keyId,
    publicationVersion,
    expiresAt,
    catalogBytes: catalog.bytes,
    catalogSha256,
    bundle,
  })
  const signatureBase64 = Buffer.from(await crypto.subtle.sign("Ed25519", keyPair.privateKey, message)).toString(
    "base64",
  )
  const envelopeBytes = encoder.encode(
    `${JSON.stringify({
      protocol: "opencorvus/expert-squad-catalog-signatures@1",
      threshold: 1,
      catalog,
      bundle,
      publicationVersion,
      expiresAt,
      signatures: [
        {
          algorithm: "Ed25519",
          keyId,
          messageSha256: await digest(message),
          signatureBase64,
        },
      ],
    })}\n`,
  )
  const envelopeSha256 = await digest(envelopeBytes)
  const signatures = {
    path: `/expert-squads/signatures/${envelopeSha256}.json`,
    sha256: envelopeSha256,
    bytes: envelopeBytes.byteLength,
  }
  const pointer = {
    protocol: "opencorvus/expert-squad-publication@1",
    publicationVersion,
    expiresAt,
    resources,
    catalog,
    signatures,
    bundle,
  }
  return { pointer, catalog, catalogBytes, signatures, envelopeBytes, trustedKeys }
}

function fetcher(fixture: Awaited<ReturnType<typeof publication>>, pointer: unknown = fixture.pointer) {
  const bodies = new Map<string, BodyInit>([
    ["/expert-squads/catalog.json", JSON.stringify(pointer)],
    [fixture.catalog.path, fixture.catalogBytes],
    [fixture.signatures.path, fixture.envelopeBytes],
  ])
  return async (input: RequestInfo | URL) => {
    const path = String(input)
    const body = bodies.get(path)
    return body === undefined ? new Response("not found", { status: 404 }) : new Response(body)
  }
}

async function expectFailure(promise: Promise<unknown>, message: string) {
  const error = await rejected(promise)
  expect(error).toBeInstanceOf(Error)
  if (error instanceof Error) expect(error.message).toContain(message)
}

describe("signed Expert Squad publication resolver", () => {
  test("accepts a future publication matching the website build with a trusted Ed25519 signature", async () => {
    const fixture = await publication()
    const values = new Map<string, string>()
    const result = await resolveVerifiedExpertSquadBundle({
      pointerUrl: "/expert-squads/catalog.json",
      expectedCatalog: fixture.catalog,
      expectedResources: resources,
      trustedKeys: fixture.trustedKeys,
      fetchImpl: fetcher(fixture),
      storage: { getItem: (key) => values.get(key) ?? null, setItem: (key, value) => void values.set(key, value) },
      now: Date.parse("2029-01-01T00:00:00Z"),
    })
    expect(result.sha256).toBe("a".repeat(64))
    expect(result.publicationVersion).toBe(7)
    expect(values.get("opencorvus.expertSquadPublicationVersion")).toBe("7")
  })

  test("rejects a pointer without the signature envelope", async () => {
    const fixture = await publication()
    await expectFailure(
      resolveVerifiedExpertSquadBundle({
        pointerUrl: "/expert-squads/catalog.json",
        expectedCatalog: fixture.catalog,
        expectedResources: resources,
        trustedKeys: fixture.trustedKeys,
        fetchImpl: fetcher(fixture, { ...fixture.pointer, signatures: undefined }),
        now: Date.parse("2029-01-01T00:00:00Z"),
      }),
      "signature envelope reference is missing",
    )
  })

  test("rejects expiry, rollback, and byte-binding failures", async () => {
    const fixture = await publication()
    await expectFailure(
      resolveVerifiedExpertSquadBundle({
        pointerUrl: "/expert-squads/catalog.json",
        expectedCatalog: fixture.catalog,
        expectedResources: resources,
        trustedKeys: fixture.trustedKeys,
        fetchImpl: fetcher(fixture),
        now: Date.parse("2031-01-01T00:00:00Z"),
      }),
      "publication is expired",
    )
    await expectFailure(
      resolveVerifiedExpertSquadBundle({
        pointerUrl: "/expert-squads/catalog.json",
        expectedCatalog: fixture.catalog,
        expectedResources: resources,
        trustedKeys: fixture.trustedKeys,
        fetchImpl: fetcher(fixture),
        storage: { getItem: () => "8", setItem: () => undefined },
        now: Date.parse("2029-01-01T00:00:00Z"),
      }),
      "publication version was rolled back",
    )
    await expectFailure(
      resolveVerifiedExpertSquadBundle({
        pointerUrl: "/expert-squads/catalog.json",
        expectedCatalog: { ...fixture.catalog, bytes: fixture.catalog.bytes + 1 },
        expectedResources: resources,
        trustedKeys: fixture.trustedKeys,
        fetchImpl: fetcher(fixture),
        now: Date.parse("2029-01-01T00:00:00Z"),
      }),
      "catalog does not match this website build",
    )
  })

  test("an open page rechecks the publication before fetching and after receiving the bytes", async () => {
    const bytes = encoder.encode("signed bundle")
    const bundle = {
      path: "/archive", bytes: bytes.length, sha256: await digest(bytes),
      publicationVersion: 7, expiresAt: "2030-01-01T00:00:00Z",
    }
    let version = "8"
    const storage = { getItem: () => version }
    const before = fetchVerifiedExpertSquadBundle(bundle, async () => new Response(null, { status: 410 }), storage)
    expect(await rejected(before)).toBeInstanceOf(PublicationSuperseded)
    version = "7"
    const during = fetchVerifiedExpertSquadBundle(bundle, async () => {
      version = "8"
      return new Response(bytes)
    }, storage)
    expect(await rejected(during)).toBeInstanceOf(PublicationSuperseded)
  })

  test("a revision download verifies the page descriptor even when the active archive changes", async () => {
    const bytes = encoder.encode("revision")
    const descriptor = { path: "/api/registry/v1/squads/test/archive", bytes: bytes.length, sha256: await digest(bytes) }
    const blob = await fetchVerifiedArchive(descriptor, async () => new Response(bytes))
    expect(await blob.text()).toBe("revision")
    await expectFailure(fetchVerifiedArchive(descriptor, async () => new Response("repacked")), "bundle digest does not match")
    await expectFailure(fetchVerifiedArchive(descriptor, async () => new Response("short")), "bundle byte length does not match")
  })

  test("downloads only bytes that match the signed bundle reference", async () => {
    const bytes = encoder.encode("verified bundle")
    const sha256 = await digest(bytes)
    const bundle = {
      path: `/expert-squads/bundles/${sha256}/all-expert-squads.zip`,
      sha256,
      bytes: bytes.byteLength,
      publicationVersion: 1,
      expiresAt: "2030-01-01T00:00:00Z",
    }
    expect(await rejected(
      fetchVerifiedExpertSquadBundle({ ...bundle, expiresAt: "2000-01-01T00:00:00Z" }, async () => new Response(bytes)),
    )).toBeInstanceOf(PublicationExpired)
    await expectFailure(
      fetchVerifiedExpertSquadBundle(bundle, async () => new Response(new Uint8Array(bytes.length))),
      "bundle digest does not match",
    )
    const blob = await fetchVerifiedExpertSquadBundle(bundle, async () => new Response(bytes))
    expect(Buffer.from(await blob.arrayBuffer())).toEqual(Buffer.from(bytes))
    await expectFailure(
      fetchVerifiedExpertSquadBundle(bundle, async () => new Response("tampered")),
      "bundle byte length does not match",
    )
  })
})

test("publication identity binds the active inventory and both resource classes", () => {
  const distribution = { ...resources, catalogSha256: "a".repeat(64) }
  expect(
    [
      distribution,
      { ...distribution, catalogSha256: "b".repeat(64) },
      { ...distribution, total: resources.total + 1 },
    ].map((active) => matchesDistribution(active, resources.total, distribution)),
  ).toEqual([true, false, false])
})

import { StorageUnavailable, versionStorage } from "../src/lib/market-client"
test("unavailable rollback storage returns an explicit initialization error", () => {
  const storage = versionStorage(() => {
    throw new Error("denied")
  })
  expect(() => storage.getItem("version")).toThrow(StorageUnavailable)
  expect(() => storage.setItem("version", "2")).toThrow(StorageUnavailable)
})

async function expectUnavailable(promise: Promise<unknown>, detail?: string) {
  const failure = await rejected(promise)
  expect(failure).toBeInstanceOf(PublicationUnavailable)
  if (detail && failure instanceof Error) expect(failure.message).toContain(detail)
}

test("publication preparation can retry a transport outage with the same signed inputs", async () => {
  const fixture = await publication()
  const fetchPublication = fetcher(fixture)
  let attempts = 0
  const options = {
    pointerUrl: "/expert-squads/catalog.json",
    expectedCatalog: fixture.catalog,
    expectedResources: resources,
    trustedKeys: fixture.trustedKeys,
    async fetchImpl(input: RequestInfo | URL) {
      if (String(input) === fixture.catalog.path && ++attempts === 1) return new Response(null, { status: 503 })
      return fetchPublication(input)
    },
  }
  await expectUnavailable(resolveVerifiedExpertSquadBundle(options))
  expect(await resolveVerifiedExpertSquadBundle(options)).toMatchObject({ publicationVersion: 7 })
  expect(attempts).toBe(2)
  await expectUnavailable(resolveVerifiedExpertSquadBundle({
    ...options,
    fetchImpl: async () => { throw new TypeError("offline") },
  }))
  await expectUnavailable(fetchVerifiedArchive(fixture.pointer.bundle, async () => new Response(null, { status: 502 })))
  await expectUnavailable(
    fetchVerifiedArchive(fixture.pointer.bundle, async () => new Response("invalid")),
    "Invalid Expert Squad publication: bundle byte length does not match",
  )
})

test("market registry reads distinguish a missing record from a temporary service outage", async () => {
  const response = { status: 200, headers: new Headers() }
  expect(await marketPage("root", response, async () => ({ record: undefined }))).toEqual({ page: { record: undefined } })
  expect(response.status).toBe(200)
  for (const locale of ["root", "zh-cn"] as const) {
    await marketPage(locale, response, async () => {
      throw new Error("registry unavailable")
    })
    expect([response.status, response.headers.get("Cache-Control")]).toEqual([503, "no-store"])
  }
})

test("publication transport bounds fragmented, oversized and stalled responses", async () => {
  const bytes = encoder.encode("revision")
  using server = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    fetch(req) {
      const path = new URL(req.url).pathname
      if (path === "/pointer") return new Response(new Uint8Array(65537))
      return new Response(new ReadableStream<Uint8Array>({
        async start(controller) {
          controller.enqueue(bytes.slice(0, 3))
          if (path === "/stall") return
          await Bun.sleep(5)
          controller.enqueue(bytes.slice(3))
          if (path === "/overflow") controller.enqueue(Uint8Array.of(1))
          controller.close()
        },
      }))
    },
  })
  const sha256 = await digest(bytes)
  const descriptor = (path: string) => ({ path: server.url.origin + path, bytes: bytes.length, sha256 })
  expect(await (await fetchVerifiedArchive(descriptor("/ok"))).text()).toBe("revision")
  await expectUnavailable(fetchVerifiedArchive(descriptor("/overflow")), "byte length exceeds 8")
  await expectUnavailable(fetchVerifiedArchive({ ...descriptor("/ok"), bytes: 9 }), "byte length does not match")
  await expectUnavailable(fetchVerifiedArchive(descriptor("/stall"), fetch, 150), "Timed out reading")
  const fixture = await publication()
  const options = {
    pointerUrl: server.url.origin + "/pointer",
    expectedCatalog: fixture.catalog, expectedResources: resources, trustedKeys: fixture.trustedKeys,
    now: Date.parse("2029-01-01T00:00:00Z"),
  }
  await expectUnavailable(resolveVerifiedExpertSquadBundle(options), "byte length exceeds 65536")
  const read = fetcher(fixture)
  await expectUnavailable(resolveVerifiedExpertSquadBundle({
    ...options, pointerUrl: "/expert-squads/catalog.json",
    fetchImpl: async input => String(input) === fixture.catalog.path
      ? new Response(new Uint8Array(fixture.catalog.bytes + 1))
      : read(input),
  }), `byte length exceeds ${fixture.catalog.bytes}`)
})

import { describe, expect, test } from "bun:test"
import { createOpenCorvusClient } from "../src/client.js"
import {
  renderExpertSquadPackageFiles,
  validateExpertSquadPackageDefinition,
} from "../src/expert-squad/files.js"
import { ExpertSquadValidationError } from "../src/expert-squad/diagnostics.js"
import { routeAcceptsOptionalProjectDirectory, routeRequiresProjectDirectory } from "../src/route-policy.js"

describe("Round 21 SDK remediation (EK-06, EK-08)", () => {
  test("EK-06: promotes raw Unicode x-opencorvus-directory headers across all header forms on optional-directory attachment routes", async () => {
    const unicodeDir = "D:\\workspace\\甲 🦉\\project"
    expect(routeRequiresProjectDirectory("/attachment/prj_1/blob.bin", "GET")).toBe(false)
    expect(routeAcceptsOptionalProjectDirectory("/attachment/prj_1/blob.bin", "GET")).toBe(true)
    expect(routeAcceptsOptionalProjectDirectory("/attachment/prj_1/blob.bin/reference", "GET")).toBe(true)
    expect(routeAcceptsOptionalProjectDirectory("/doc", "GET")).toBe(false)

    const capturedUrls: string[] = []
    const capturedDirHeaders: Array<string | null> = []
    const mockFetch: typeof fetch = (async (input: RequestInfo | URL) => {
      const req = input instanceof Request ? input : new Request(input)
      capturedUrls.push(req.url)
      capturedDirHeaders.push(req.headers.get("x-opencorvus-directory"))
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })
    }) as typeof fetch

    const client = createOpenCorvusClient({ baseUrl: "http://127.0.0.1:18395", fetch: mockFetch })

    // 1. Per-call raw object headers on attachment.get and attachment.reference
    await client.client.get({
      url: "/attachment/{projectID}/{name}",
      path: { projectID: "prj_1", name: "a.bin" },
      headers: { "x-opencorvus-directory": unicodeDir },
    })
    await client.client.get({
      url: "/attachment/{projectID}/{name}/reference",
      path: { projectID: "prj_1", name: "a.bin" },
      headers: [["x-opencorvus-directory", unicodeDir]],
    })

    // 2. Client default headers with Unicode directory
    const defaultClient = createOpenCorvusClient({
      baseUrl: "http://127.0.0.1:18395",
      fetch: mockFetch,
      headers: { "x-opencorvus-directory": unicodeDir },
    })
    await defaultClient.client.get({
      url: "/attachment/{projectID}/{name}",
      path: { projectID: "prj_1", name: "b.bin" },
    })

    // 3. setConfig headers with Unicode directory
    const configuredClient = createOpenCorvusClient({ baseUrl: "http://127.0.0.1:18395", fetch: mockFetch })
    configuredClient.client.setConfig({ headers: { "x-opencorvus-directory": unicodeDir } })
    await configuredClient.client.get({
      url: "/attachment/{projectID}/{name}/reference",
      path: { projectID: "prj_1", name: "c.bin" },
    })

    // 4. Explicit query directory takes precedence over raw header
    const explicitQueryDir = "D:\\workspace\\explicit-甲"
    await configuredClient.client.get({
      url: "/attachment/{projectID}/{name}",
      path: { projectID: "prj_1", name: "d.bin" },
      query: { directory: explicitQueryDir },
    })

    // 5. Pure global route (/doc) stays clean without ?directory=
    await configuredClient.client.get({ url: "/doc" })

    // 6. Client default `directory` option does NOT force a boundary onto optional attachment reads when no header/query is passed
    const fallbackOnlyClient = createOpenCorvusClient({
      baseUrl: "http://127.0.0.1:18395",
      directory: unicodeDir,
      fetch: mockFetch,
    })
    await fallbackOnlyClient.client.get({
      url: "/attachment/{projectID}/{name}",
      path: { projectID: "prj_1", name: "e.bin" },
    })

    expect(new URL(capturedUrls[0]!).searchParams.get("directory")).toBe(unicodeDir)
    expect(new URL(capturedUrls[1]!).searchParams.get("directory")).toBe(unicodeDir)
    expect(new URL(capturedUrls[2]!).searchParams.get("directory")).toBe(unicodeDir)
    expect(new URL(capturedUrls[3]!).searchParams.get("directory")).toBe(unicodeDir)
    expect(new URL(capturedUrls[4]!).searchParams.get("directory")).toBe(explicitQueryDir)
    expect(new URL(capturedUrls[5]!).searchParams.get("directory")).toBeNull()
    expect(new URL(capturedUrls[6]!).searchParams.get("directory")).toBeNull()
    expect(capturedDirHeaders.every((value) => value === null)).toBe(true)
  })

  test("EK-08: rejects lone UTF-16 surrogates in expert-squad package text files while preserving supplementary Unicode and binary assets", () => {
    const baseManifest = {
      product_pillars: ["code"] as const,
      schema_version: 2 as const,
      namespace: "example",
      id: "alpha-squad",
      name: "Alpha Squad",
      label: "Alpha Squad",
      version: "2026.12.29.1",
      readme: "README.md",
      selector: {
        summary: "Authoring validation test squad",
        selection_guidance: "Select for alpha authoring validation.",
        instructions: "selector.md",
      },
      capability_sets: {},
      capability_projection: {
        scheduler: {
          base_role: "orchestrator" as const,
          capability_refs: [],
        },
        agents: {
          builder: {
            label: "Alpha builder",
            base_role: "build" as const,
            capability_refs: [],
          },
        },
      },
    }

    const binaryBytes = new Uint8Array([0x00, 0x80, 0xff, 0x2a])
    const valid = validateExpertSquadPackageDefinition({
      manifest: baseManifest,
      files: {
        "README.md": "# Alpha Squad 🦉\n",
        "selector.md": "Use Alpha Squad for 🦉 review tasks.\n",
        "assets/note.txt": "Supplementary emoji 🦉 ok",
        "assets/raw.bin": binaryBytes,
      },
    })
    const rendered = renderExpertSquadPackageFiles(valid)
    expect(rendered["assets/note.txt"]).toBe("Supplementary emoji 🦉 ok")
    expect(rendered["assets/raw.bin"]).toEqual(binaryBytes)

    for (const [field, badFiles] of [
      [
        "files.README.md",
        {
          "README.md": "A\ud800B",
          "selector.md": "Select alpha.",
        },
      ],
      [
        "files.selector.md",
        {
          "README.md": "# Alpha",
          "selector.md": "\ud800",
        },
      ],
      [
        "files.assets/n.txt",
        {
          "README.md": "# Alpha",
          "selector.md": "Select alpha.",
          "assets/n.txt": "A\ud800B",
        },
      ],
    ] as const) {
      let caught: unknown
      try {
        validateExpertSquadPackageDefinition({ manifest: baseManifest, files: badFiles })
      } catch (error) {
        caught = error
      }
      expect(caught).toBeInstanceOf(ExpertSquadValidationError)
      const diagnostics = (caught as ExpertSquadValidationError).diagnostics
      expect(diagnostics.some((entry) => entry.path === field && entry.message.includes("UTF-16"))).toBe(true)
    }
  })
})

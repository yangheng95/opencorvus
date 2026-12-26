import { afterAll, expect, test } from "bun:test"
import { Auth } from "@/auth"
import { Config } from "@/config/config"
import { Env } from "@/env"
import { Instance } from "@/project/instance"
import { ProviderAuth } from "@/provider/auth"
import { Provider } from "@/provider/provider"
import { resolveGoogleVertex } from "@/provider/vendor"
import { ProviderRoutes } from "@/server/routes/provider"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterAll(resetMemoryDatabase)

test("local model overrides inherit the catalog reasoning field for kimi-k2-thinking", async () => {
  const config = Config.Info.parse({
    enabled_providers: ["moonshotai"],
    provider: { moonshotai: { models: { "kimi-k2-thinking": { name: "Local Kimi" } } } },
  })
  const catalog = await Provider.catalogGlobal(config)
  expect(catalog.database.moonshotai.models["kimi-k2-thinking"]).toMatchObject({
    name: "Local Kimi",
    capabilities: { interleaved: { field: "reasoning_content" } },
  })
})

test("global credential generations refresh two live projects and the global catalog", async () => {
  await using left = await memoryProject("credential-left")
  await using right = await memoryProject("credential-right")
  const id = "generation-test"
  using hooks = ProviderAuth.TestHooks.installProjectAuthHooksForTest([
    { auth: { provider: id, methods: [{ type: "api", label: "Test key" }] } },
  ])
  const config = Config.Info.parse({
    enabled_providers: [id],
    provider: { [id]: {
      npm: "@ai-sdk/openai-compatible",
      api: "https://example.invalid/v1",
      models: { fixture: { name: "Generation" } },
    } },
  })
  const projectKeys = (directory: string) => Instance.provide({
    directory,
    fn: async () => {
      const defaults = await Provider.catalog()
      const scoped = await Provider.catalog({ config })
      return [defaults.providers[id]?.key, scoped.providers[id]?.key]
    },
  })
  try {
    for (const project of [left, right]) {
      await Instance.provide({ directory: project.path, fn: () => Config.updateProjectPatch(config) })
    }
    for (const key of ["fictional-first", "fictional-second"]) {
      await Instance.provide({ directory: left.path, fn: () => Auth.set(id, { type: "api", key }) })
      expect(await projectKeys(left.path)).toEqual([key, key])
      expect(await projectKeys(right.path)).toEqual([key, key])
      expect((await Provider.catalogGlobal(config)).providers[id]?.key).toBe(key)
    }
    const response = await Instance.provide({
      directory: left.path,
      fn: async () => ProviderRoutes().request("/" + id + "/auth/execute", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ method: 0, inputs: { key: "fictional-route" } }),
      }),
    })
    expect(await response.json()).toEqual({ ok: true, issues: [] })
    expect(await projectKeys(right.path)).toEqual(["fictional-route", "fictional-route"])
    expect((await Provider.catalogGlobal(config)).providers[id]?.key).toBe("fictional-route")
    await Auth.remove(id)
    expect((await Provider.catalogGlobal(config)).database[id].apiKeyConfigured).toBe(false)
  } finally {
    await Auth.remove(id)
    await Provider.resetAll()
  }
})

test("Vertex options take precedence over credential metadata, environment and the caller's location default", async () => {
  await using project = await memoryProject("vertex-resolution")
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      for (const key of ["GOOGLE_VERTEX_LOCATION", "GOOGLE_CLOUD_LOCATION", "VERTEX_LOCATION"]) Env.remove(key)
      Env.set("GOOGLE_VERTEX_PROJECT", "project-env")
      expect(resolveGoogleVertex({}, "global")).toEqual({ project: "project-env", location: "global" })
      expect(resolveGoogleVertex({}, "us-central1")).toEqual({ project: "project-env", location: "us-central1" })
      Env.set("GOOGLE_VERTEX_LOCATION", "eu")
      const metadata = { project: "project-auth", location: "us" }
      expect(resolveGoogleVertex({}, "global", metadata)).toEqual(metadata)
      expect(resolveGoogleVertex({ location: "asia-east1" }, "global", metadata)).toEqual({
        project: "project-auth", location: "asia-east1",
      })
    },
  })
})

test("disconnect revokes the observed credential and preserves a concurrent login", async () => {
  const id = "disconnect-generation"
  const start = Promise.withResolvers<string>()
  const resume = Promise.withResolvers<void>()
  using hooks = ProviderAuth.TestHooks.installGlobalAuthHooksForTest([{
    auth: {
      provider: id, methods: [{ type: "api", label: "Test" }],
      async revoke(auth) {
        if (auth.type === "api") start.resolve(auth.key)
        await resume.promise
      },
    },
  }])
  try {
    await Auth.set(id, { type: "api", key: "first-fixture" })
    const disconnect = ProviderAuth.disconnect(id)
    expect(await start.promise).toBe("first-fixture")
    await Auth.set(id, { type: "api", key: "second-fixture" })
    resume.resolve()
    await expect(disconnect).rejects.toThrow("The newer credential was retained")
    expect(await Auth.get(id)).toEqual({ type: "api", key: "second-fixture" })
  } finally {
    resume.resolve()
    await Auth.remove(id)
  }
})

import { expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { configForDisplay } from "../../src/cli/config-display"
import { currentTestChildEnvironment } from "../fixture/current-test-child-environment"
import { memoryProject } from "../fixture/memory"

test("configuration display redacts credential leaves while preserving token budgets and ordinary names", () => {
  const fields = [
    "apiKey", "api_key", "secret", "clientSecret", "password", "auth_token", "access_token",
    "refresh_token", "bearer", "Authorization", "X-Api-Key", "SERVICE_AUTH_TOKEN",
  ]
  const options = Object.fromEntries(fields.map((field) => [field, "fictional"]))
  const limits = { max_context_tokens: 4096, preserve_recent_tokens: 512, token_budget: 1024, monkey: "label" }
  const config = { providers: [{ options, limits }], headers: { Authorization: "Bearer fictional" } }
  const safe = configForDisplay(config)
  expect(safe).toEqual({
    providers: [{ options: Object.fromEntries(fields.map((field) => [field, "<redacted>"])), limits }],
    headers: { Authorization: "<redacted>" },
  })
  expect(options.apiKey).toBe("fictional")
})

test("debug config renders the effective project budget and redacted provider settings", async () => {
  await using project = await memoryProject("debug-config-display")
  const folder = path.join(project.path, ".opencorvus")
  await fs.mkdir(folder, { recursive: true })
  await fs.writeFile(path.join(folder, "opencorvus.jsonc"), JSON.stringify({
    compaction: { max_context_tokens: 16000, preserve_recent_tokens: 3000 },
    provider: { sample: { options: { apiKey: "fictional" } } },
  }))
  const child = Bun.spawn([process.execPath, path.resolve(import.meta.dir, "../../src/index.ts"), "debug", "config"], {
    cwd: project.path,
    env: currentTestChildEnvironment(),
    stdout: "pipe",
    stderr: "pipe",
  })
  const [exit, stdout, stderr] = await Promise.all([
    child.exited, new Response(child.stdout).text(), new Response(child.stderr).text(),
  ])
  expect(exit, stderr).toBe(0)
  expect(JSON.parse(stdout)).toMatchObject({
    compaction: { max_context_tokens: 16000, preserve_recent_tokens: 3000 },
    provider: { sample: { options: { apiKey: "<redacted>" } } },
  })
})

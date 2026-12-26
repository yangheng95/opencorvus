import { expect, test } from "bun:test"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { applyDashscopeRuntime } from "../src/dashscope"

async function dataDirectory(raw?: string) {
  const root = await mkdtemp(path.join(tmpdir(), "dashscope-auth-"))
  const file = path.join(root, "auth.json")
  if (raw !== undefined) await writeFile(file, raw)
  return { root, file, [Symbol.asyncDispose]: () => rm(root, { recursive: true, force: true }) }
}

function auth(info: unknown) {
  return JSON.stringify({ "alibaba-cn": { generation: crypto.randomUUID(), info } })
}

test("reads and trims the active API credential from the canonical generation", async () => {
  await using dir = await dataDirectory(auth({ type: "api", key: "  sk-mainland-example  " }))
  expect(await applyDashscopeRuntime(dir.root)).toEqual({
    key: "sk-mainland-example",
    authPath: dir.file,
    authProvider: "alibaba-cn",
    baseURL: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    useCodingPlan: false,
  })
  await writeFile(dir.file, auth({ type: "api", key: " sk-sp-example " }))
  expect(await applyDashscopeRuntime(dir.root)).toMatchObject({ key: "sk-sp-example", useCodingPlan: true })
})

for (const [name, raw] of [
  ["generation tombstone", auth(undefined)],
  ["null credential", auth(null)],
  ["missing file", undefined],
] as const) {
  test(`${name} resolves to the unconfigured runtime`, async () => {
    await using dir = await dataDirectory(raw)
    expect(await applyDashscopeRuntime(dir.root)).toEqual({
      key: undefined,
      authPath: dir.file,
      authProvider: "alibaba-cn",
      baseURL: "https://coding.dashscope.aliyuncs.com/v1",
      useCodingPlan: false,
    })
  })
}

test("reports malformed canonical JSON with the auth path and parser error", async () => {
  await using dir = await dataDirectory("{")
  await expect(applyDashscopeRuntime(dir.root)).rejects.toMatchObject({
    message: expect.stringContaining(dir.file),
    cause: expect.any(SyntaxError),
  })
})

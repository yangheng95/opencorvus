import { afterEach, expect, test } from "bun:test"
import { writeFile } from "node:fs/promises"
import path from "node:path"
import { Identifier } from "@/id/id"
import { Instance } from "@/project/instance"
import { Session } from "@/session"
import { Database } from "@/storage/db"
import { currentTestChildEnvironment } from "../fixture/current-test-child-environment"
import { memoryProject, resetMemoryDatabase } from "../fixture/memory"

afterEach(resetMemoryDatabase)

async function runImport(directory: string, file: string) {
  const child = Bun.spawn([
    process.execPath, "run", "--no-env-file",
    `--tsconfig-override=${path.resolve(import.meta.dir, "../../tsconfig.json")}`,
    path.resolve(import.meta.dir, "../../src/index.ts"), "import", file,
  ], { cwd: directory, env: currentTestChildEnvironment(), stdin: "ignore", stdout: "pipe", stderr: "pipe" })
  const [exit, stdout, stderr] = await Promise.all([
    child.exited, new Response(child.stdout).text(), new Response(child.stderr).text(),
  ])
  return { exit, stdout: stdout.trim(), stderr }
}

test("a snapshot keeps distinct messages and diagnoses a repeated identity before import", async () => {
  await using project = await memoryProject()
  const info = await Instance.provide({
    directory: project.path,
    fn: () => Session.prepareRootNext({ directory: project.path, kind: "assistant", title: "Inspection" }),
  })
  const message = (id: string, text: string, created: number) => ({
    info: {
      id, sessionID: info.id, role: "user", author: "user", agent: "chat",
      model: { providerID: "local", modelID: "test" }, time: { created },
    },
    parts: [{ id: Identifier.ascending("part"), messageID: id, sessionID: info.id, type: "text", text }],
  })
  const first = message(Identifier.ascending("message"), "West 41", info.time.created)
  const file = path.join(project.path, "snapshot.json")
  const load = async (secondID: string) => {
    const messages = [first, message(secondID, "East 42", info.time.created + 1)]
    await writeFile(file, JSON.stringify({ info, messages }))
    return runImport(project.path, file)
  }
  const rejected = await load(first.info.id)
  expect(rejected.exit, rejected.stderr || rejected.stdout).toBe(1)
  expect(rejected.stderr).toContain("Duplicate message ID in session snapshot")
  const secondID = Identifier.ascending("message")
  const accepted = await load(secondID)
  expect(accepted, accepted.stderr).toMatchObject({ exit: 0, stdout: `Imported session: ${info.id}` })
  Database.close()
  expect(await Session.messages({ sessionID: info.id })).toMatchObject([
    { info: { id: first.info.id }, parts: [{ text: "West 41" }] },
    { info: { id: secondID }, parts: [{ text: "East 42" }] },
  ])
}, 120_000)

test("session import reports the file that is missing or malformed", async () => {
  await using project = await memoryProject()
  const file = path.join(project.path, "bad.json")
  const missing = await runImport(project.path, file)
  expect(missing.exit).toBe(1)
  expect(missing.stderr).toContain(`Import file not found: ${file}`)
  await writeFile(file, "{")
  const malformed = await runImport(project.path, file)
  expect(malformed.exit).toBe(1)
  expect(malformed.stderr).toContain(`Import file is not valid JSON: ${file}`)
}, 120_000)

import { expect, test } from "bun:test"
import path from "node:path"

const docs = path.resolve(import.meta.dir, "../src/content/docs")

async function examples(page: string): Promise<unknown[]> {
  const source = await Bun.file(path.join(docs, `${page}.mdx`)).text()
  return Array.from(source.matchAll(/^```jsonc?\s*\n([\s\S]*?)^```/gm), ([, body]) => Bun.JSONC.parse(body!))
}

test("English and Chinese configuration examples agree and parse with Config.Info", async () => {
  const configurations: unknown[] = []
  for (const page of ["tools", "mcp-servers", "models"]) {
    const english = await examples(page)
    const chinese = await examples(`zh-cn/${page}`)
    expect(english.length).toBeGreaterThan(0)
    expect(chinese).toEqual(english)
    configurations.push(...english, ...chinese)
  }
  // Resolve backend aliases in their owning package, keeping server modules
  // out of the website's TypeScript and production dependency graphs.
  const result = Bun.spawnSync({
    cwd: path.resolve(import.meta.dir, "../../opencorvus"),
    cmd: [
      process.execPath,
      "--eval",
      `
      import * as Config from "./src/config/schema"
      const examples = await Bun.stdin.json()
      for (const [index, example] of examples.entries()) {
        const parsed = Config.Info.safeParse(example)
        if (!parsed.success) throw new Error("Example " + index + ": " + parsed.error.message)
      }
      console.log(examples.length)
    `,
    ],
    stdin: Buffer.from(JSON.stringify(configurations)),
    stdout: "pipe",
    stderr: "pipe",
  })
  expect(result.exitCode, result.stderr.toString()).toBe(0)
  expect(Number(result.stdout.toString())).toBe(configurations.length)
}, 60_000)

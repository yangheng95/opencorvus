import { expect, test } from "bun:test"
import { Log } from "@/util/log"
import { Lock } from "@/util/lock"

test("stalled initialization keeps a bounded recent window with original severity and context", async () => {
  await Log.close()
  const logger = Log.create({ service: "pending" })
  let ready!: Promise<void>
  {
    await using held = await Lock.write("log.lifecycle")
    ready = Log.init({ print: false, dev: true })
    logger.error("first error", { sequence: 0 })
    for (let i = 1; i <= 1024; i++) logger.info("startup", { sequence: i, text: "x".repeat(4096) })
    logger.warn("finished", { sequence: 1025 })
  }
  await ready
  await Log.flush()
  const lines = (await Log.read({ lines: 2000 })).lines.map(line => JSON.parse(line))
  expect(lines[0]).toMatchObject({ service: "pending", level: "error", message: "first error", data: { sequence: 0 } })
  expect(lines.at(-1)).toMatchObject({ level: "warn", data: { sequence: 1025 } })
  expect(lines.at(-2)).toMatchObject({ data: { sequence: 1024 } })
  expect(lines.length).toBeLessThanOrEqual(258)
  await Log.close()
  {
    await using held = await Lock.write("log.lifecycle")
    ready = Log.init({ print: false, dev: true })
    for (let i = 1; i <= 800; i++) logger.info("short", { sequence: i })
  }
  await ready
  await Log.flush()
  const small = (await Log.read({ lines: 1000 })).lines.map(line => JSON.parse(line).data.sequence)
  expect(small).toEqual(Array.from({ length: 512 }, (_, index) => 289 + index))
})

test("rotated production and development files share a single 24 MiB retention budget", async () => {
  const logger = Log.create({ service: "retained" })
  for (const dev of [true, false, false, true]) {
    await Log.init({ dev, print: false })
    for (let index = 0; index < 19; index++) logger.info("rotate", { index, text: "x".repeat(512 * 1024) })
    logger.error("latest", { dev })
    await Log.flush()
    const files = await Log.files()
    expect(files.length).toBeLessThanOrEqual(3)
    expect(files.reduce((total, file) => total + file.size, 0)).toBeLessThanOrEqual(24 * 1024 * 1024)
    expect(JSON.parse((await Log.read({ lines: 1 })).lines[0]!)).toMatchObject({ level: "error", data: { dev } })
  }
}, 60_000)

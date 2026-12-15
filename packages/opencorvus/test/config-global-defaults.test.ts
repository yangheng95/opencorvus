import { afterEach, describe, expect, test } from "bun:test"
import { mkdir, readFile, rm, writeFile } from "node:fs/promises"
import path from "node:path"
import { GlobalBus } from "@/bus/global"
import { Config } from "@/config/config"
import { ConfigPaths } from "@/config/paths"
import { Global } from "@/global"
import { Filesystem } from "@/util/filesystem"
import { GlobalConversationService } from "@/chat/global-chat-service"

const filename = path.join(Global.Path.config, ConfigPaths.CANONICAL_FILE_NAME)

async function source(text?: string) {
  await mkdir(Global.Path.config, { recursive: true })
  if (text === undefined) await rm(filename, { force: true })
  else await writeFile(filename, text)
  Config.global.reset()
}

afterEach(() => source())

describe.serial("effective global configuration defaults", () => {
  test("a foreground read during settlement leaves the next global change visible to subscribers", async () => {
    const name = `public-${crypto.randomUUID()}.txt`
    const reference = path.join(Global.Path.config, name)
    const events: string[] = []
    const done = Promise.withResolvers<void>()
    const listen = async (event: { directory?: string; payload: { type?: string } }) => {
      if (event.directory !== "global" || event.payload.type !== "global.disposed") return
      try {
        const value = (await Config.getGlobal()).username
        events.push(`event ${value}`)
        if (value === "middle") {
          await Filesystem.writeAtomic(reference, "final")
          events.push(`read ${(await Config.getGlobal()).username}`)
        } else if (value === "final") done.resolve()
      } catch (error) {
        done.reject(error)
      }
    }
    await mkdir(Global.Path.config, { recursive: true })
    await writeFile(reference, "initial")
    try {
      await source(JSON.stringify({ username: `{file:${name}}` }))
      expect((await Config.getGlobal()).username).toBe("initial")
      GlobalBus.on("event", listen)
      await Filesystem.writeAtomic(reference, "middle")
      await Promise.race([done.promise, Bun.sleep(10_000)])
      expect({ events, source: await readFile(reference, "utf8") }).toEqual({
        events: ["event middle", "read final", "event final"],
        source: "final",
      })
    } finally {
      GlobalBus.off("event", listen)
      await source()
      await rm(reference)
    }
  })

  for (const [label, text] of [
    ["absent", undefined],
    ["empty", ""],
    ["whitespace", " \n\t"],
    ["empty object", "{}"],
  ] as const) {
    test(`${label} source yields canonical defaults and conversation preflight`, async () => {
      await source(text)
      const expected = Config.Info.parse({})
      expect(await Config.global()).toEqual(expected)
      const configSnapshot = await Config.getGlobal()
      expect(configSnapshot).toEqual(expected)
      const result = await GlobalConversationService.preflight({ configSnapshot })
      expect(result.initialOverlay).toEqual({ prompt_profile: { active: "dynamic" } })
    })
  }

  test("source revision changes publish explicit settings and then canonical defaults", async () => {
    await source(JSON.stringify({ prompt_profile: { active: "luna" }, username: "configured-user" }))
    expect((await Config.getGlobal()).prompt_profile).toEqual({ active: "luna" })
    await writeFile(filename, "\n")
    expect(await Config.getGlobal()).toEqual(Config.Info.parse({}))
    await writeFile(filename, JSON.stringify({ username: "next-user" }))
    expect((await Config.global()).username).toBe("next-user")
    expect((await Config.global()).prompt_profile).toEqual({ active: "dynamic" })
  })

  test("first atomic write receives canonical defaults and publishes the requested setting", async () => {
    await source()
    let observed: unknown
    await Config.updateGlobalPatchAtomic((effective, writable) => {
      observed = { effective, writable }
      return { username: "first-write" }
    })
    expect(observed).toEqual({ effective: Config.Info.parse({}), writable: {} })
    expect((await Config.getGlobal()).username).toBe("first-write")
    expect((await Config.getGlobal()).prompt_profile).toEqual({ active: "dynamic" })
  })

  test("experimental source publishes its current declared settings through canonical normalization", async () => {
    await source(
      JSON.stringify({
        experimental: {
          auto_question: false,
          disable_paste_summary: true,
          mcp_timeout: 1200,
          continue_loop_on_deny: false,
        },
      }),
    )
    expect((await Config.getGlobal()).experimental).toEqual({
      auto_question: false,
      disable_paste_summary: true,
      mcp_timeout: 1200,
    })
  })
})

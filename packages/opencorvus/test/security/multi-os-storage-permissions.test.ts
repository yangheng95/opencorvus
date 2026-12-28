import { describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { Config } from "../../src/config/config"
import { Global } from "../../src/global"
import { Database } from "../../src/storage/db"
import { Log } from "../../src/util/log"
import { tmpdir } from "../fixture/fixture"

describe("multi-OS storage and sensitive file permissions", () => {
  test("Global.bootstrap, global config, SQLite database, and logs initialize cleanly with owner-only POSIX modes", async () => {
    await using scratch = await tmpdir()
    const runtimeRoot = path.join(scratch.path, "runtime-home")
    await Global.provideRoot(runtimeRoot, async () => {
      await Global.bootstrap()

      for (const dir of [Global.Path.root, Global.Path.config, Global.Path.data, Global.Path.log, Global.Path.overlayWebview]) {
        const stat = await fs.stat(dir)
        expect(stat.isDirectory()).toBe(true)
        if (process.platform !== "win32") expect(stat.mode & 0o777).toBe(0o700)
      }

      const configPath = path.join(Global.Path.config, "opencorvus.jsonc")
      await Config.updateGlobalPatch({ logLevel: "INFO" })
      const configStat = await fs.stat(configPath)
      expect(configStat.isFile()).toBe(true)
      if (process.platform !== "win32") expect(configStat.mode & 0o777).toBe(0o600)

      await Log.init({ print: false, dev: true, level: "INFO" })
      const logFile = Log.file()
      expect(path.dirname(logFile)).toBe(Global.Path.log)
      expect(path.basename(logFile)).toMatch(new RegExp(`^\\d{4}-\\d\\d-\\d\\dT\\d{6}-${process.pid}-\\d+\\.log$`))
      const logStat = await fs.stat(logFile)
      expect(logStat.isFile()).toBe(true)
      if (process.platform !== "win32") expect(logStat.mode & 0o777).toBe(0o600)

      Database.close()
      Database.Client()
      const dbPath = Database.Path()
      const dbStat = await fs.stat(dbPath)
      expect(dbStat.isFile()).toBe(true)
      if (process.platform !== "win32") {
        expect((await fs.stat(path.dirname(dbPath))).mode & 0o777).toBe(0o700)
        expect(dbStat.mode & 0o777).toBe(0o600)
        for (const sidecar of [`${dbPath}-wal`, `${dbPath}-shm`]) {
          const sidecarStat = await fs.stat(sidecar).catch(() => undefined)
          if (sidecarStat) expect(sidecarStat.mode & 0o777).toBe(0o600)
        }
      }
      Database.close()
    })
  }, 60_000)
})

import { afterEach, describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import http from "node:http"
import path from "node:path"
import { FormatError } from "@/cli/error"
import { InvalidNetworkOptionError, resolveNetworkOptions } from "@/cli/network"
import { Global } from "@/global"
import { ModelsDev } from "@/provider/models"
import { Log } from "@/util/log"
import { tmpdir } from "./fixture/fixture"

const originalModelsUrl = process.env.OPENCORVUS_MODELS_URL

afterEach(async () => {
  await Log.close()
  if (originalModelsUrl === undefined) delete process.env.OPENCORVUS_MODELS_URL
  else process.env.OPENCORVUS_MODELS_URL = originalModelsUrl
})

describe("Round 19 Slices BU & BV positive backend remediation contracts", () => {
  test("BU-02: dev mode uses per-process log files so secondary CLI commands preserve live server logs", async () => {
    await using scratch = await tmpdir()
    const runtimeRoot = path.join(scratch.path, "bu02-home")
    await Global.provideRoot(runtimeRoot, async () => {
      await Global.bootstrap()
      await Log.init({ dev: true, print: false, level: "INFO" })
      const serverLogPath = Log.file()
      const serverLogName = path.basename(serverLogPath)
      expect(serverLogName).toMatch(new RegExp(`^\\d{4}-\\d\\d-\\d\\dT\\d{6}-${process.pid}-\\d+\\.log$`))

      const marker = `bu02-live-marker-${Date.now()}`
      Log.create({ service: "bu02-server" }).info(marker, { stage: "before-cli" })
      await Log.flush()

      // Invoke a real secondary CLI process in dev mode sharing the exact same OPENCORVUS_HOME.
      const env = { ...process.env, OPENCORVUS_HOME: runtimeRoot, OPENCORVUS_TEST_ISOLATED: "1" }
      const child = Bun.spawnSync(
        [process.execPath, "run", path.resolve(import.meta.dir, "../src/index.ts"), "debug", "paths"],
        { cwd: path.resolve(import.meta.dir, ".."), env, stdout: "pipe", stderr: "pipe" },
      )
      expect(child.exitCode).toBe(0)

      // The running process's log file must still exist intact with the pre-CLI marker and accept new entries.
      const markerAfter = `bu02-after-marker-${Date.now()}`
      Log.create({ service: "bu02-server" }).info(markerAfter, { stage: "after-cli" })
      await Log.flush()

      const content = await fs.readFile(serverLogPath, "utf8")
      expect(content).toContain(marker)
      expect(content).toContain(markerAfter)

      const files = await Log.files()
      expect(files.some((entry) => entry.name === serverLogName && entry.current)).toBe(true)
      expect(files.length).toBeGreaterThanOrEqual(2)
    })
  }, 60_000)

  test("BU-03: OPENCORVUS_MODELS_URL resolves as a complete catalog URL without duplicating /api.json", async () => {
    await using scratch = await tmpdir()
    const runtimeRoot = path.join(scratch.path, "bu03-home")
    const seenPaths: string[] = []
    const payload = {
      bu03local: {
        id: "bu03local",
        name: "BU03 Local Catalog",
        env: ["BU03_LOCAL_API_KEY"],
        models: {
          echo: {
            id: "echo",
            name: "BU03 Echo",
            release_date: "2026-01-01",
            attachment: false,
            reasoning: false,
            temperature: true,
            tool_call: true,
            limit: { context: 32000, output: 4096 },
            options: {},
          },
        },
      },
    }
    const server = http.createServer((req, res) => {
      seenPaths.push(req.url ?? "")
      if (req.url === "/api.json") {
        res.writeHead(200, { "content-type": "application/json" })
        res.end(JSON.stringify(payload))
        return
      }
      res.writeHead(404, { "content-type": "application/json" })
      res.end(JSON.stringify({ error: "Unknown catalog path" }))
    })
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
    try {
      const address = server.address()
      if (!address || typeof address === "string") throw new Error("Expected TCP address")
      const fullUrl = `http://127.0.0.1:${address.port}/api.json`
      process.env.OPENCORVUS_MODELS_URL = fullUrl
      expect(ModelsDev.catalogUrl()).toBe(fullUrl)

      await Global.provideRoot(runtimeRoot, async () => {
        await Global.bootstrap()
        const refreshed = await ModelsDev.refresh()
        expect(refreshed.ok).toBe(true)
        expect(seenPaths).toEqual(["/api.json"])
        const catalog = await ModelsDev.get()
        expect(catalog.bu03local?.models.echo?.name).toBe("BU03 Echo")
      })
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  }, 60_000)

  test("BU-05: invalid serve --port fails with typed CliInvalidNetworkOptionError and clean CLI diagnostics before startup warnings", async () => {
    let caught: unknown
    try {
      await resolveNetworkOptions({
        port: 65536,
        hostname: "127.0.0.1",
        mdns: false,
        "mdns-domain": undefined,
        cors: [],
      })
    } catch (error) {
      caught = error
    }
    expect(InvalidNetworkOptionError.isInstance(caught)).toBe(true)
    expect(FormatError(caught)).toBe("Invalid --port value: 65536 (expected an integer between 0 and 65535)")

    await using scratch = await tmpdir()
    const runtimeRoot = path.join(scratch.path, "bu05-home")
    const env = {
      ...process.env,
      OPENCORVUS_HOME: runtimeRoot,
      OPENCORVUS_TEST_ISOLATED: "1",
    }
    delete env.OPENCORVUS_SERVER_PASSWORD
    const child = Bun.spawnSync(
      [
        process.execPath,
        "run",
        path.resolve(import.meta.dir, "../src/index.ts"),
        "serve",
        "--port",
        "65536",
        "--hostname",
        "127.0.0.1",
        "--project-dir",
        scratch.path,
      ],
      { cwd: path.resolve(import.meta.dir, ".."), env, stdout: "pipe", stderr: "pipe" },
    )
    const stdout = new TextDecoder().decode(child.stdout).trim()
    const stderr = new TextDecoder().decode(child.stderr).trim()
    expect(child.exitCode).toBe(1)
    expect(stdout).toBe("")
    expect(stderr).toBe("Error: Invalid --port value: 65536 (expected an integer between 0 and 65535)")
  }, 60_000)
})

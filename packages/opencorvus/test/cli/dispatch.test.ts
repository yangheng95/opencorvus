import { expect, test } from "bun:test"
import { mkdtempSync } from "node:fs"
import path from "node:path"
import { commandHelp } from "../../src/cli/registry"
import { FormatError } from "../../src/cli/error"
import { ExitCode } from "../../src/cli/exit"
import { isJsonRun } from "../../src/cli/run-error"
import { splitMcpCommand } from "../../src/cli/cmd/mcp"
import { displayWidth } from "../../src/cli/terminal/width"
import { currentTestChildEnvironment } from "../fixture/current-test-child-environment"

test("root command groups give each workflow a stable home", () => {
  const groups = commandHelp()
    .trim()
    .split("\n\n")
    .map((section) => section.split("\n"))
  expect(groups.map(([, ...rows]) => rows.map((row) => row.trim().split(" ")[0]))).toEqual([
    ["run", "review", "github", "pr"],
    ["resume", "fork", "session", "export", "import", "stats"],
    ["config", "status", "auth", "models", "project", "agent", "squad", "skill", "mcp", "doctor", "sandbox"],
    ["serve", "acp", "mission", "task", "ledger", "permission", "question"],
    ["upgrade", "uninstall", "db", "debug", "generate", "completion"],
  ])
})

test("exit status distinguishes runtime, interaction, output and process outcomes", () => {
  expect(ExitCode).toEqual({
    OK: 0,
    FAILURE: 1,
    INTERACTION_REQUIRED: 3,
    STRUCTURED_OUTPUT_FAILED: 4,
    INTERRUPTED: 130,
  })
})

test("run error output follows the root operation, option values and end-of-options marker", () => {
  const cases: [string[], string][] = [
    [["run", "--format", "json"], "json"],
    [["--profile", "studio-full", "exec", "hi", "--format=json"], "json"],
    [["--print-logs", "-p", "hi", "--format", "json"], "json"],
    [["--format=json", "--print", "hi"], "json"],
    [["draft", "--format=json"], "json"],
    [["resume", "--last", "--json"], "json"],
    [["--profile", "run", "github", "--format=json"], "text"],
    [["--log-level", "exec", "--format=json"], "json"],
    [["--model", "run", "--format=json"], "json"],
    [["--format=json", "--session", "bad"], "json"],
    [["--format", "json", "--session", "bad", "-p"], "json"],
    [["github", "run", "--format=json"], "text"],
    [["github", "--format=json", "-p"], "text"],
    [["models", "--json"], "json"],
    [["models", "--format=json"], "json"],
    [["stats", "--json"], "json"],
    [["stats", "--format=json"], "json"],
    [["skill", "list", "--format=json"], "json"],
    [["session", "list", "--format=json", "-p"], "json"],
    [["run", "--", "--format=json"], "text"],
    [["run", "--format=default"], "text"],
  ]
  for (const [args, mode] of cases) expect(isJsonRun(args) ? "json" : "text", args.join(" ")).toBe(mode)
})

test("structured CLI errors preserve their actionable diagnostics", () => {
  const format = (name: string, data: unknown) => FormatError({ name, data })
  expect(FormatError(Object.assign(new Error("invalid option"), { name: "YError" }))).toBe("invalid option")
  const locked = FormatError(Object.assign(new Error("locked"), { code: "SQLITE_BUSY" }))
  expect(locked).toContain("locked")
  expect(locked).toContain("SQLITE_BUSY")
  const target = { operation: "list", baseUrl: "http://localhost" }
  const unauthorized = format("CliAttachError", { ...target, status: 401, detail: "unauthorized" })
  for (const detail of [target.operation, target.baseUrl, "401", "unauthorized"]) expect(unauthorized).toContain(detail)
  expect(format("CliAttachError", target)).toContain(target.baseUrl)
  expect(format("MCPFailed", { name: "local-server" })).toContain("local-server")
  const missing = format("ProviderModelNotFoundError", { providerID: "p", modelID: "m", suggestions: ["alt-a", "alt-b"] })
  for (const detail of ["p/m", "alt-a", "alt-b"]) expect(missing).toContain(detail)
  expect(format("ProviderInitError", { providerID: "test-provider" })).toContain("test-provider")
  expect(format("ConfigJsonError", { path: "f", message: "bad token" })).toContain("bad token")
  const typo = format("ConfigDirectoryTypoError", { dir: "tools", path: "config-dir", suggestion: "tool" })
  for (const detail of ["tools", "config-dir", "tool"]) expect(typo).toContain(detail)
  expect(format("ConfigFrontmatterError", { message: "missing header" })).toBe("missing header")
  const invalid = format("ConfigInvalidError", {
    path: "config-file",
    message: "invalid value",
    issues: [{ message: "expected string", path: ["a", 1] }],
  })
  for (const detail of ["config-file", "invalid value", "expected string", "a.1"]) expect(invalid).toContain(detail)
  expect(format("UICancelledError", undefined)).toBe("")
})

test("MCP local commands preserve literal executable paths, arguments and empty strings", () => {
  expect(
    splitMcpCommand(String.raw`"C:\Program Files\MCP\tool.exe"   --dir 'D:\My Folder' --key="some value" ""`),
  ).toEqual([String.raw`C:\Program Files\MCP\tool.exe`, "--dir", String.raw`D:\My Folder`, "--key=some value", ""])
  expect(splitMcpCommand(String.raw`node my\ script.js "say \"hi\""`)).toEqual(["node", "my script.js", 'say "hi"'])
  expect(() => splitMcpCommand('node "broken')).toThrow("Unclosed quote in MCP command")
  expect(() => splitMcpCommand("  ")).toThrow("MCP command requires an executable")
})

test("grapheme width accounts for combining marks and wide scripts", () => {
  const titles = ["a", "项目分析".repeat(4), "東京", "서울", "e\u0301 👩‍💻"]
  expect(titles.map(displayWidth)).toEqual([1, 32, 4, 4, 4])
})

test("static session classification and template contracts agree in a fresh process", () => {
  const base = currentTestChildEnvironment()
  const root = mkdtempSync(path.join(base.OPENCORVUS_TEST_PROCESS_ROOT!, "metadata-"))
  const child = Bun.spawnSync(
    [
      process.execPath,
      "--no-env-file",
      "--eval",
      `
    const { Database } = await import("./src/storage/db")
    const { Global } = await import("./src/global")
    const { Database: SQLite } = await import("bun:sqlite")
    const { unlinkSync } = await import("node:fs")
    await Global.bootstrap()
    const db = new SQLite(Database.Path(), { create: true })
    db.exec("CREATE TABLE metadata_probe (id INTEGER PRIMARY KEY)")
    db.close()
    const { RuntimeTemplateRegistry: registry } = await import("./src/agent/runtime-template-registry")
    const { AgentRuntimeMetadata } = await import("./src/session/agent-runtime-metadata")
    const metadata = registry.ids.map(id => registry.metadata(id))
    const state = Database.hasOpenConnection() ? "open" : "closed"
    // Full prompt resolution is deliberately runtime-dependent. Compare it
    // against the static projection using the factory definitions on a fresh root.
    unlinkSync(Database.Path())
    const contracts = registry.ids.map(id => {
      const { corePromptSeed, baseToolPool, ...contract } = registry.get(id)
      return contract
    })
    console.log(JSON.stringify({ metadata, contracts, state, after: Database.hasOpenConnection() ? "open" : "closed", kinds: AgentRuntimeMetadata.AGENT_OWNED_SESSION_KINDS }))
  `,
    ],
    {
      cwd: path.resolve(import.meta.dir, "../.."),
      env: { ...base, OPENCORVUS_HOME: root },
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
      timeout: 30_000,
    },
  )
  expect(child.exitCode, child.stderr.toString()).toBe(0)
  const result = JSON.parse(child.stdout.toString())
  expect([result.state, result.after]).toEqual(["closed", "closed"])
  expect(result.metadata).toEqual(result.contracts)
  expect(result.metadata).toContainEqual(
    expect.objectContaining({ id: "build", dispatchAdapterID: "build", templateABIVersion: 1 }),
  )
  expect(result.kinds).toContain("build")
}, 40_000)

import { local } from "../../src/cli/interactive/i18n"
import { expect, test } from "bun:test"
import { mkdtempSync } from "node:fs"
import path from "node:path"
import { language } from "../../src/cli/interactive/i18n"
import { commandHelp } from "../../src/cli/registry"
import { FormatError } from "../../src/cli/error"
import { ExitCode } from "../../src/cli/exit"
import { isJsonRun } from "../../src/cli/run-error"
import { splitMcpCommand } from "../../src/cli/cmd/mcp"
import { formatSessionTable } from "../../src/cli/cmd/session"
import { displayWidth } from "../../src/cli/terminal/width"
import { currentTestChildEnvironment } from "../fixture/current-test-child-environment"

test("root command groups give each workflow a stable home", () => {
  const groups = commandHelp()
    .trim()
    .split("\n\n")
    .map((section) => section.split("\n"))
  expect(groups.map(([name]) => name)).toEqual(
    language() === "zh-CN"
      ? ["执行", "会话", "配置与诊断", "服务与控制", "维护与调试"]
      : ["Execution", "Sessions", "Configuration & Diagnostics", "Server & Control Plane", "Maintenance & Debug"],
  )
  expect(groups.map(([, ...rows]) => rows.map((row) => row.trim().split(" ")[0]))).toEqual([
    ["run", "review", "github", "pr"],
    ["resume", "fork", "session", "export", "import", "stats"],
    ["config", "status", "auth", "models", "agent", "mcp", "doctor", "sandbox"],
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
    [["--profile", "run", "models", "--format=json"], "text"],
    [["--log-level", "exec", "--format=json"], "json"],
    [["--model", "run", "--format=json"], "json"],
    [["--format=json", "--session", "bad"], "json"],
    [["--format", "json", "--session", "bad", "-p"], "json"],
    [["github", "run", "--format=json"], "text"],
    [["models", "--format=json", "-p"], "text"],
    [["session", "list", "--format=json", "-p"], "json"],
    [["run", "--", "--format=json"], "text"],
    [["run", "--format=default"], "text"],
  ]
  for (const [args, mode] of cases) expect(isJsonRun(args) ? "json" : "text", args.join(" ")).toBe(mode)
})

test("structured CLI errors preserve their actionable diagnostics", () => {
  const format = (name: string, data: unknown) => FormatError({ name, data })
  expect(FormatError(Object.assign(new Error("invalid option"), { name: "YError" }))).toBe("invalid option")
  expect(FormatError(Object.assign(new Error("locked"), { code: "SQLITE_BUSY" }))).toBe(
    [
      "locked (SQLITE_BUSY)",
      local("Wait for other database operations to finish and try again.", "请等待其他数据库操作结束后重试。"),
      local(
        "If upgrading, first close older OpenCorvus instances using the same data directory.",
        "升级时请先关闭使用同一数据目录的旧版 OpenCorvus 实例。",
      ),
    ].join("\n"),
  )
  const target = { operation: "list", baseUrl: "http://localhost" }
  expect(format("CliAttachError", { ...target, status: 401, detail: "unauthorized" })).toBe(
    local(
      'list failed against http://localhost (HTTP 401)\nunauthorized\nSet OPENCORVUS_SERVER_PASSWORD (and OPENCORVUS_SERVER_USERNAME if it is not "opencorvus").',
      "list 请求失败 · http://localhost (HTTP 401)\nunauthorized\n请设置 OPENCORVUS_SERVER_PASSWORD。用户名非 opencorvus 时还需设置 OPENCORVUS_SERVER_USERNAME。",
    ),
  )
  expect(format("CliAttachError", target)).toBe(
    local(
      "list failed against http://localhost\nIs a server running there? Start one with `opencorvus serve`, or pass --url.",
      "list 请求失败 · http://localhost\n请运行 opencorvus serve 启动服务，或使用 --url 指定地址。",
    ),
  )
  expect(format("MCPFailed", { name: "local" })).toBe(
    local(
      'MCP server "local" failed. Check its configuration and run `opencorvus mcp auth` if authentication is required.',
      "MCP 服务器 local 连接失败。请检查配置，需要认证时运行 opencorvus mcp auth。",
    ),
  )
  expect(format("ProviderModelNotFoundError", { providerID: "p", modelID: "m", suggestions: ["a", "b"] })).toBe(
    [
      local("Model not found: p/m", "未找到模型 p/m"),
      local("Did you mean: a, b", "可能的模型：a, b"),
      local("Try: `opencorvus models` to list available models", "运行 opencorvus models 查看可用模型。"),
      local(
        "Or check your config (opencorvus.jsonc) provider/model names",
        "或检查 opencorvus.jsonc 中的服务商和模型名称。",
      ),
    ].join("\n"),
  )
  expect(format("ProviderInitError", { providerID: "p" })).toBe(
    local(
      'Failed to initialize provider "p". Check credentials and configuration.',
      "服务商 p 初始化失败，请检查凭据和配置。",
    ),
  )
  expect(format("ConfigJsonError", { path: "f", message: "bad token" })).toBe(
    local("Config file at f is not valid JSON(C): bad token", "配置文件 f 不是有效的 JSON(C): bad token"),
  )
  expect(format("ConfigDirectoryTypoError", { dir: "tools", path: "f", suggestion: "tool" })).toBe(
    local(
      'Directory "tools" in f is not valid. Rename the directory to "tool" or remove it. This is a common typo.',
      "目录 tools 在 f 中无效，请改名为 tool 或移除。",
    ),
  )
  expect(format("ConfigFrontmatterError", { message: "missing header" })).toBe("missing header")
  expect(
    format("ConfigInvalidError", {
      path: "f",
      message: "invalid",
      issues: [{ message: "expected string", path: ["a", 1] }],
    }),
  ).toBe(
    local(
      "Configuration is invalid at f: invalid\n↳ expected string a.1",
      "配置无效 · f: invalid\n↳ expected string a.1",
    ),
  )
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

test("session table aligns the timestamp at a display cell across scripts", () => {
  const titles = ["a", "项目分析".repeat(4), "東京", "서울", "e\u0301 👩‍💻"]
  expect(titles.map(displayWidth)).toEqual([1, 32, 4, 4, 4])
  const [header, rule, ...rows] = formatSessionTable(
    titles.map((title, i) => ({
      id: "s" + i,
      title,
      time: { updated: 1000 },
    })),
  ).split(/\r?\n/)
  expect(displayWidth(header.slice(0, header.indexOf(local("Updated", "更新时间"))))).toBe(56)
  expect(displayWidth(rule)).toBe(displayWidth(header))
  const timestamp = rows[0].slice(56)
  expect(timestamp).toMatch(/\d/)
  expect(rows.map((row) => displayWidth(row.slice(0, row.indexOf(timestamp))))).toEqual([56, 56, 56, 56, 56])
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

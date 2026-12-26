import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test"
import { createServer, type Server as HttpServer } from "node:http"
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { Auth } from "@/auth"
import { Config } from "@/config/config"
import { Global } from "@/global"
import { Instance } from "@/project/instance"
import { ProviderDiscovery } from "@/provider/discovery"
import { ModelsDev } from "@/provider/models"
import { Provider } from "@/provider/provider"
import { Server } from "@/server/server"
import { memoryProject, resetMemoryDatabase } from "../fixture/memory"

const authPath = path.join(Global.Path.data, "auth.json")
const discoveryStatePath = path.join(Global.Path.data, "provider-discovery-state.json")

let originalConfig: Config.Info
let originalAuth: Buffer | undefined
let originalDiscoveryState: Buffer | undefined
let project: Awaited<ReturnType<typeof memoryProject>>
let mockServer: HttpServer
let mockOrigin = ""
let tempRoot = ""

function probeFetch(run: (...args: Parameters<typeof fetch>) => Promise<Response>): typeof fetch {
  return Object.assign(run, { preconnect() {} })
}

async function resetProviderCaches() {
  Config.global.reset()
  await Config.state.resetAll()
  await Provider.resetAll()
}

function makeFakeJwt(payload: Record<string, unknown>): string {
  const header = Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT" })).toString("base64url")
  const claims = Buffer.from(JSON.stringify(payload)).toString("base64url")
  return `${header}.${claims}.signature`
}

beforeAll(async () => {
  originalConfig = await Config.getGlobal()
  originalAuth = await readFile(authPath).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return undefined
    throw error
  })
  originalDiscoveryState = await readFile(discoveryStatePath).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return undefined
    throw error
  })
  project = await memoryProject("provider-discovery")
  tempRoot = await mkdtemp(path.join(os.tmpdir(), "opencorvus-discovery-test-"))

  mockServer = createServer(async (req, res) => {
    const pathname = req.url ?? ""
    let bodyText = ""
    for await (const chunk of req) bodyText += chunk.toString()

    // Mock Ollama native API (/api/tags + /api/show) + OpenAI-compatible streaming (/v1/chat/completions)
    if (pathname === "/ollama/api/tags" && req.method === "GET") {
      res.writeHead(200, { "Content-Type": "application/json" })
      res.end(
        JSON.stringify({
          models: [
            { name: "qwen3-coder:8b", details: { family: "qwen3" } },
            { name: "nomic-embed-text:latest", details: { family: "nomic-bert" } },
          ],
        }),
      )
      return
    }

    if (pathname === "/ollama/api/show" && req.method === "POST") {
      const payload = JSON.parse(bodyText) as { model?: string }
      if (payload.model === "nomic-embed-text:latest") {
        res.writeHead(200, { "Content-Type": "application/json" })
        res.end(
          JSON.stringify({
            capabilities: ["embedding"],
            model_info: { "nomic-bert.context_length": 8192 },
          }),
        )
        return
      }
      res.writeHead(200, { "Content-Type": "application/json" })
      res.end(
        JSON.stringify({
          capabilities: ["completion", "tools", "thinking"],
          model_info: { "qwen3.context_length": 65536 },
        }),
      )
      return
    }

    if (pathname === "/ollama/v1/chat/completions" && req.method === "POST") {
      const payload = JSON.parse(bodyText) as { model: string }
      const chunk = {
        id: "chatcmpl-ollama-1",
        object: "chat.completion.chunk",
        created: 1,
        model: payload.model,
        choices: [{ index: 0, delta: { content: "OK" }, finish_reason: null }],
      }
      const finish = {
        ...chunk,
        choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
        usage: { prompt_tokens: 4, completion_tokens: 1, total_tokens: 5 },
      }
      res.writeHead(200, { "Content-Type": "text/event-stream" })
      res.end(`data: ${JSON.stringify(chunk)}\n\ndata: ${JSON.stringify(finish)}\n\ndata: [DONE]\n\n`)
      return
    }

    // Mock LM Studio REST v0 (/api/v0/models)
    if (pathname === "/lmstudio/api/v0/models" && req.method === "GET") {
      res.writeHead(200, { "Content-Type": "application/json" })
      res.end(
        JSON.stringify({
          data: [
            { id: "qwen2.5-vl-7b-instruct", type: "vlm", max_context_length: 32768 },
            { id: "text-embedding-bge-large", type: "embeddings", max_context_length: 512 },
          ],
        }),
      )
      return
    }

    // Mock Claude Code custom Anthropic proxy (/anthropic-proxy/v1/messages)
    if (pathname === "/anthropic-proxy/v1/messages" && req.method === "POST") {
      if (req.headers["x-api-key"] !== "sk-ant-claude-proxy-1234567890") {
        res.writeHead(401, { "Content-Type": "application/json" })
        res.end(JSON.stringify({ error: { message: "Invalid x-api-key" } }))
        return
      }
      const payload = JSON.parse(bodyText) as { model: string }
      res.writeHead(200, { "Content-Type": "text/event-stream" })
      res.end(
        [
          `event: message_start\ndata: ${JSON.stringify({
            type: "message_start",
            message: {
              id: "msg_claude_proxy_1",
              type: "message",
              role: "assistant",
              content: [],
              model: payload.model,
              stop_reason: null,
              stop_sequence: null,
              usage: { input_tokens: 4, output_tokens: 0 },
            },
          })}`,
          `event: content_block_start\ndata: ${JSON.stringify({
            type: "content_block_start",
            index: 0,
            content_block: { type: "text", text: "" },
          })}`,
          `event: content_block_delta\ndata: ${JSON.stringify({
            type: "content_block_delta",
            index: 0,
            delta: { type: "text_delta", text: "OK" },
          })}`,
          `event: content_block_stop\ndata: ${JSON.stringify({ type: "content_block_stop", index: 0 })}`,
          `event: message_delta\ndata: ${JSON.stringify({
            type: "message_delta",
            delta: { stop_reason: "end_turn", stop_sequence: null },
            usage: { output_tokens: 1 },
          })}`,
          `event: message_stop\ndata: ${JSON.stringify({ type: "message_stop" })}`,
          "",
        ].join("\n\n"),
      )
      return
    }

    res.writeHead(404, { "Content-Type": "application/json" })
    res.end(JSON.stringify({ error: { message: `Unhandled test route ${pathname}` } }))
  })

  await new Promise<void>((resolve) => mockServer.listen(0, "127.0.0.1", resolve))
  const address = mockServer.address()
  if (!address || typeof address === "string") throw new Error("Expected bound TCP port")
  mockOrigin = `http://127.0.0.1:${address.port}`
})

beforeEach(async () => {
  await Config.writeGlobal(Config.Info.parse({}))
  await rm(authPath, { force: true })
  await rm(discoveryStatePath, { force: true })
  await resetProviderCaches()
})

afterAll(async () => {
  await Instance.disposeAll()
  await Config.writeGlobal(originalConfig)
  if (originalAuth === undefined) await rm(authPath, { force: true })
  else await writeFile(authPath, originalAuth, { mode: 0o600 })
  if (originalDiscoveryState === undefined) await rm(discoveryStatePath, { force: true })
  else await writeFile(discoveryStatePath, originalDiscoveryState, { mode: 0o600 })
  await resetProviderCaches()
  await new Promise<void>((resolve, reject) => mockServer.close((err) => (err ? reject(err) : resolve())))
  await rm(tempRoot, { recursive: true, force: true })
  await resetMemoryDatabase()
  await project[Symbol.asyncDispose]()
})

describe.serial("ProviderDiscovery static parsers and normalizers", () => {
  test("statically parses POSIX, Fish, PowerShell, and Windows HKCU Environment assignments", () => {
    const posix = ProviderDiscovery.parseStaticEnvAssignments(
      [
        "# shell profile",
        'export OPENAI_API_KEY="sk-proj-first-value-123456"',
        'export OPENAI_API_KEY="sk-proj-override-value-789012" # trailing comment',
        "ANTHROPIC_API_KEY='sk-ant-api03-static-key-345678'",
        'DYNAMIC_KEY="$(security find-generic-password -w)"',
        "EXPANDED_KEY=$OTHER_SECRET",
      ].join("\n"),
      "posix",
    )
    expect(posix).toEqual({
      OPENAI_API_KEY: "sk-proj-override-value-789012",
      ANTHROPIC_API_KEY: "sk-ant-api03-static-key-345678",
    })

    const fish = ProviderDiscovery.parseStaticEnvAssignments(
      [
        "set -gx XAI_API_KEY 'xai-fish-key-1234567890'",
        'set --export --global DYNAMIC_FISH "$HOME/secret"',
      ].join("\n"),
      "fish",
    )
    expect(fish).toEqual({
      XAI_API_KEY: "xai-fish-key-1234567890",
    })

    const powershell = ProviderDiscovery.parseStaticEnvAssignments(
      [
        "$env:DEEPSEEK_API_KEY = 'sk-deepseek-ps-1234567890'",
        '$env:OPENROUTER_API_KEY = "sk-or-v1-ps-0987654321" # inline comment',
        '$env:DYNAMIC_PS = "$(Get-Secret)"',
      ].join("\r\n"),
      "powershell",
    )
    expect(powershell).toEqual({
      DEEPSEEK_API_KEY: "sk-deepseek-ps-1234567890",
      OPENROUTER_API_KEY: "sk-or-v1-ps-0987654321",
    })

    const registry = ProviderDiscovery.parseWindowsRegQueryEnv(
      [
        "",
        "HKEY_CURRENT_USER\\Environment",
        "    Path    REG_EXPAND_SZ    %USERPROFILE%\\AppData\\Local\\Microsoft\\WindowsApps",
        "    GROQ_API_KEY    REG_SZ    gsk_registry_static_key_123456789",
        "",
      ].join("\r\n"),
    )
    expect(registry).toEqual({
      GROQ_API_KEY: "gsk_registry_static_key_123456789",
    })
  })

  test("normalizes Claude Code custom Anthropic base URLs and loopback runtime origins", () => {
    expect(ProviderDiscovery.normalizeClaudeCodeAnthropicBaseURL("https://open.bigmodel.cn/api/anthropic")).toBe(
      "https://open.bigmodel.cn/api/anthropic/v1",
    )
    expect(ProviderDiscovery.normalizeClaudeCodeAnthropicBaseURL("http://127.0.0.1:8080/anthropic-proxy/v1/")).toBe(
      "http://127.0.0.1:8080/anthropic-proxy/v1",
    )
    expect(ProviderDiscovery.resolveLoopbackRuntimeOrigin("localhost:11435", 11434)).toBe("http://127.0.0.1:11435")
    expect(ProviderDiscovery.resolveLoopbackRuntimeOrigin("https://remote.example.com:11434", 11434)).toBe(
      "http://127.0.0.1:11434",
    )
  })
})

describe.serial("ProviderDiscovery full ecosystem scan, activation, dismissal, and HTTP routes", () => {
  test("scans shell files, CLIs, cloud profiles, and local runtimes with embedding filtering and priority deduplication", async () => {
    const home = path.join(tempRoot, "home-scan")
    await mkdir(path.join(home, ".claude"), { recursive: true })
    await mkdir(path.join(home, ".gemini"), { recursive: true })
    await mkdir(path.join(home, ".aws"), { recursive: true })
    await mkdir(path.join(home, ".config", "gcloud", "configurations"), { recursive: true })
    await mkdir(path.join(home, ".local", "share", "opencode"), { recursive: true })

    // Shell file with static key + placeholder key
    await writeFile(
      path.join(home, ".zshrc"),
      [
        'export DEEPSEEK_API_KEY="sk-deepseek-zsh-9988776655"',
        'export MISTRAL_API_KEY="your_api_key_here"',
      ].join("\n"),
    )

    // Claude Code with proxy baseURL (without /v1, matching real Claude Code settings.json)
    await writeFile(
      path.join(home, ".claude", "settings.json"),
      JSON.stringify({
        env: {
          ANTHROPIC_API_KEY: "sk-ant-claude-proxy-1234567890",
          ANTHROPIC_BASE_URL: `${mockOrigin}/anthropic-proxy`,
        },
      }),
    )

    // Gemini CLI oauth_creds.json without OPENCORVUS_GOOGLE_OAUTH_CLIENT_ID -> routes to Gemini API key method
    await writeFile(path.join(home, ".gemini", "oauth_creds.json"), JSON.stringify({ refresh_token: "1//gemini" }))

    // Single AWS profile -> 1-click activatable external auth
    await writeFile(path.join(home, ".aws", "config"), "[profile bedrock-dev]\nregion = us-west-2\n")

    // Google Cloud ADC + default project -> 1-click activatable external auth
    await writeFile(
      path.join(home, ".config", "gcloud", "application_default_credentials.json"),
      JSON.stringify({ type: "authorized_user", refresh_token: "1//adc" }),
    )
    await writeFile(
      path.join(home, ".config", "gcloud", "configurations", "config_default"),
      "[core]\nproject = vertex-prod-123\n[compute]\nregion = us-central1\n",
    )

    // OpenCode CLI auth.json with xAI API key
    await writeFile(
      path.join(home, ".local", "share", "opencode", "auth.json"),
      JSON.stringify({
        xai: { type: "api", key: "xai-opencode-imported-key-123456" },
      }),
    )

    const scan = () => Instance.provide({
      directory: project.path,
      fn: () =>
        ProviderDiscovery.scan({
          scope: "project",
          probe: {
            home,
            platform: "linux",
            processEnv: {},
            projectDirectory: project.path,
            which: (cmd) => (cmd === "gh" ? "/usr/bin/gh" : undefined),
            fetch: probeFetch((input, init) => {
              const url = String(input)
              if (url.startsWith("http://127.0.0.1:11434")) {
                return fetch(url.replace("http://127.0.0.1:11434", `${mockOrigin}/ollama`), init)
              }
              if (url.startsWith("http://127.0.0.1:1234")) {
                return fetch(url.replace("http://127.0.0.1:1234", `${mockOrigin}/lmstudio`), init)
              }
              return fetch(input, init)
            }),
            readRegistryEnv: async () => ({}),
          },
        }),
    })
    const report = await scan()

    const byProvider = new Map(report.items.map((item) => [item.providerID, item]))

    expect(byProvider.get("deepseek")).toMatchObject({
      providerID: "deepseek",
      status: "activatable",
      sourceKind: "shell_env",
      sourceName: "~/.zshrc",
      envVarName: "DEEPSEEK_API_KEY",
      dismissed: false,
    })

    expect(byProvider.get("anthropic")).toMatchObject({
      providerID: "anthropic",
      status: "activatable",
      sourceKind: "external_cli",
      sourceName: "Claude Code",
      detail: `${mockOrigin}/anthropic-proxy/v1`,
      action: {
        kind: "activate",
        targetID: "cli:claude:api",
        credentialKind: "api_key",
        hasCustomBaseURL: true,
      },
    })

    expect(byProvider.get("google")).toMatchObject({
      providerID: "google",
      status: "auth_required",
      sourceKind: "external_cli",
      sourceName: "Gemini CLI",
      action: {
        kind: "provider_auth",
        methodType: "api",
      },
    })

    expect(byProvider.get("amazon-bedrock")).toMatchObject({
      providerID: "amazon-bedrock",
      status: "activatable",
      sourceKind: "external_cli",
      action: {
        kind: "activate",
        targetID: "cli:aws:profile:bedrock-dev",
        credentialKind: "external",
      },
    })

    expect(byProvider.get("google-vertex")).toMatchObject({
      providerID: "google-vertex",
      status: "activatable",
      sourceKind: "external_cli",
      detail: "vertex-prod-123 (us-central1)",
      action: {
        kind: "activate",
        targetID: "cli:gcloud:adc",
        credentialKind: "external",
      },
    })

    expect(byProvider.get("xai")).toMatchObject({
      providerID: "xai",
      status: "activatable",
      sourceKind: "external_cli",
      sourceName: "OpenCode CLI",
      action: {
        kind: "activate",
        targetID: "cli:opencode:xai",
        credentialKind: "api_key",
      },
    })

    expect(byProvider.get("github-copilot")).toMatchObject({
      providerID: "github-copilot",
      status: "auth_required",
      sourceKind: "external_cli",
      action: {
        kind: "provider_auth",
        methodType: "oauth",
      },
    })

    // Ollama keeps only completion-capable chat model qwen3-coder:8b (excluding embedding-only nomic-embed-text:latest)
    expect(byProvider.get("ollama")).toMatchObject({
      providerID: "ollama",
      status: "activatable",
      sourceKind: "local_runtime",
      action: {
        kind: "activate",
        targetID: "local:ollama",
        credentialKind: "local",
        modelCount: 1,
        sampleModels: ["qwen3-coder:8b"],
      },
    })

    // LM Studio keeps only vlm/llm model qwen2.5-vl-7b-instruct (excluding embeddings model)
    expect(byProvider.get("lmstudio")).toMatchObject({
      providerID: "lmstudio",
      status: "activatable",
      sourceKind: "local_runtime",
      action: {
        kind: "activate",
        targetID: "local:lmstudio",
        credentialKind: "local",
        modelCount: 1,
        sampleModels: ["qwen2.5-vl-7b-instruct"],
      },
    })

    const identities = (items: typeof report.items) =>
      items.map(({ providerID, fingerprint }) => ({ providerID, fingerprint })).sort((a, b) => a.providerID.localeCompare(b.providerID))
    expect(identities((await scan()).items)).toEqual(identities(report.items))
  })

  test("activates local Ollama runtime globally and passes keyless live streaming inference", async () => {
    const home = path.join(tempRoot, "home-activate-ollama")
    await mkdir(home, { recursive: true })

    const probe: ProviderDiscovery.ProbeContext = {
      home,
      platform: "linux",
      processEnv: {},
      projectDirectory: project.path,
      which: () => undefined,
      fetch: probeFetch((input, init) => {
        const url = String(input)
        if (url.startsWith(`${mockOrigin}/ollama`)) return fetch(input, init)
        if (url.startsWith("http://127.0.0.1:11434")) {
          return fetch(url.replace("http://127.0.0.1:11434", `${mockOrigin}/ollama`), init)
        }
        return fetch(input, init)
      }),
      readRegistryEnv: async () => ({}),
    }

    const ollamaActivation = await Instance.provide({
      directory: project.path,
      fn: () =>
        ProviderDiscovery.activate({
          targetID: "local:ollama",
          scope: "project",
          probe,
        }),
    })
    expect(ollamaActivation).toMatchObject({
      ok: true,
      providerID: "ollama",
      connected: true,
      modelCount: 1,
      defaultModelID: "qwen3-coder:8b",
    })

    const globalCfgAfterOllama = await Config.getGlobal()
    expect(globalCfgAfterOllama.provider?.ollama?.models?.["qwen3-coder:8b"]).toMatchObject({
      name: "qwen3-coder:8b",
      tool_call: true,
      reasoning: true,
      limit: { context: 65536 },
    })
    await Server.App().request("/global/config", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        provider: {
          ollama: {
            ...globalCfgAfterOllama.provider?.ollama,
            api: `${mockOrigin}/ollama/v1`,
          },
        },
      }),
    })
    const ollamaTestRes = await Server.App().request("/global/providers/ollama/test", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ modelID: "qwen3-coder:8b" }),
    })
    expect(ollamaTestRes.status).toBe(200)
    expect(await ollamaTestRes.json()).toMatchObject({
      ok: true,
      status: "connected",
      providerID: "ollama",
      modelID: "qwen3-coder:8b",
      output: "OK",
    })
  })

  test("activates Claude Code custom Anthropic proxy base URL and passes live streaming inference", async () => {
    const home = path.join(tempRoot, "home-activate-claude")
    await mkdir(path.join(home, ".claude"), { recursive: true })
    await writeFile(
      path.join(home, ".claude", "settings.json"),
      JSON.stringify({
        env: {
          ANTHROPIC_API_KEY: "sk-ant-claude-proxy-1234567890",
          ANTHROPIC_BASE_URL: `${mockOrigin}/anthropic-proxy`,
        },
      }),
    )

    const probe: ProviderDiscovery.ProbeContext = {
      home,
      platform: "linux",
      processEnv: {},
      projectDirectory: project.path,
      which: () => undefined,
      fetch: probeFetch(async () => new Response("offline", { status: 503 })),
      readRegistryEnv: async () => ({}),
    }

    const claudeActivation = await Instance.provide({
      directory: project.path,
      fn: () =>
        ProviderDiscovery.activate({
          targetID: "cli:claude:api",
          scope: "project",
          probe,
        }),
    })
    expect(claudeActivation).toMatchObject({
      ok: true,
      providerID: "anthropic",
      connected: true,
    })
    expect((await Config.getGlobal()).provider?.anthropic?.options?.baseURL).toBe(
      `${mockOrigin}/anthropic-proxy/v1`,
    )
    const claudeTestRes = await Server.App().request("/provider/anthropic/test", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-opencorvus-directory": project.path,
      },
      body: JSON.stringify({}),
    })
    expect(claudeTestRes.status).toBe(200)
    expect(await claudeTestRes.json()).toMatchObject({
      ok: true,
      status: "connected",
      providerID: "anthropic",
      output: "OK",
    })
  })

  test("projects and activates Codex CLI OAuth tokens with exact Codex model identities", async () => {
    const home = path.join(tempRoot, "home-activate-codex")
    await mkdir(path.join(home, ".codex"), { recursive: true })
    const accessJwt = makeFakeJwt({
      exp: Math.floor(Date.now() / 1000) + 3600,
      chatgpt_account_id: "acct_codex_team_42",
    })
    await writeFile(
      path.join(home, ".codex", "auth.json"),
      JSON.stringify({
        tokens: {
          access_token: accessJwt,
          refresh_token: "rt_codex_refresh_token_1234567890",
          account_id: "acct_codex_team_42",
        },
      }),
    )

    const probe: ProviderDiscovery.ProbeContext = {
      home,
      platform: "linux",
      processEnv: {},
      projectDirectory: project.path,
      which: () => undefined,
      fetch: probeFetch(async () => new Response("offline", { status: 503 })),
      readRegistryEnv: async () => ({}),
    }

    const catalog = await ModelsDev.get()
    const originalCatalogBytes = await readFile(ModelsDev.catalogPath()).catch(() => undefined)
    try {
      const codexModelDeclaration = (id: string): ModelsDev.Model => ({
        id,
        name: id,
        release_date: "2026-10-14",
        attachment: false,
        reasoning: true,
        temperature: false,
        tool_call: true,
        modalities: { input: ["text"], output: ["text"] },
        cost: { input: 1, output: 2 },
        limit: { context: 400_000, input: 272_000, output: 128_000 },
        options: {},
      })
      await writeFile(
        ModelsDev.catalogPath(),
        JSON.stringify({
          ...catalog,
          openai: {
            ...catalog.openai,
            models: {
              ...catalog.openai?.models,
              "gpt-5.4": codexModelDeclaration("gpt-5.4"),
              "gpt-5.4-mini": codexModelDeclaration("gpt-5.4-mini"),
            },
          },
        }),
      )
      ModelsDev.Data.reset()
      await Provider.resetAll()

      const preCodexScan = await Instance.provide({
        directory: project.path,
        fn: () => ProviderDiscovery.scan({ scope: "project", probe }),
      })
      expect(preCodexScan.items.find((item) => item.providerID === "openai")).toMatchObject({
        providerID: "openai",
        status: "activatable",
        sourceName: "OpenAI Codex CLI",
        action: {
          kind: "activate",
          targetID: "cli:codex:oauth",
          credentialKind: "oauth",
          modelCount: 2,
          sampleModels: ["gpt-5.4-mini", "gpt-5.4"],
        },
      })

      const codexActivation = await Instance.provide({
        directory: project.path,
        fn: () =>
          ProviderDiscovery.activate({
            targetID: "cli:codex:oauth",
            scope: "project",
            probe,
          }),
      })
      expect(codexActivation).toMatchObject({
        ok: true,
        providerID: "openai",
        connected: true,
        modelCount: 2,
        defaultModelID: "gpt-5.4-mini",
      })
      expect(await Auth.get("openai")).toMatchObject({
        type: "oauth",
        methodID: "chatgpt-browser",
        accountId: "acct_codex_team_42",
      })
    } finally {
      if (originalCatalogBytes !== undefined) {
        await writeFile(ModelsDev.catalogPath(), originalCatalogBytes)
      } else {
        await rm(ModelsDev.catalogPath(), { force: true })
      }
      ModelsDev.Data.reset()
      await Provider.resetAll()
    }
  })

  test("persists dismissed fingerprints, refreshes fingerprint on key rotation, and serves project and global HTTP routes", async () => {
    const home = path.join(tempRoot, "home-dismiss")
    await mkdir(home, { recursive: true })
    const zshrc = path.join(home, ".zshrc")
    await writeFile(zshrc, 'export DEEPSEEK_API_KEY="sk-deepseek-initial-11111111"\n')

    const probe: ProviderDiscovery.ProbeContext = {
      home,
      platform: "linux",
      processEnv: {},
      projectDirectory: project.path,
      which: () => undefined,
      fetch: probeFetch(async () => new Response("offline", { status: 503 })),
      readRegistryEnv: async () => ({}),
    }

    const firstScan = await Instance.provide({
      directory: project.path,
      fn: () => ProviderDiscovery.scan({ scope: "project", probe }),
    })
    const initialItem = firstScan.items.find((i) => i.providerID === "deepseek")!
    expect(initialItem.dismissed).toBe(false)

    // Dismiss via HTTP route
    const dismissRes = await Server.App().request("/provider/discovery/dismiss", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-opencorvus-directory": project.path,
      },
      body: JSON.stringify({ fingerprints: [initialItem.fingerprint] }),
    })
    expect(dismissRes.status).toBe(200)
    expect(await dismissRes.json()).toEqual({
      ok: true,
      dismissedCount: 1,
    })

    const secondScan = await Instance.provide({
      directory: project.path,
      fn: () => ProviderDiscovery.scan({ scope: "project", probe }),
    })
    expect(secondScan.items.find((i) => i.providerID === "deepseek")).toMatchObject({
      fingerprint: initialItem.fingerprint, dismissed: true,
    })

    // Rotate key in ~/.zshrc -> new fingerprint re-prompts with dismissed: false
    await writeFile(zshrc, 'export DEEPSEEK_API_KEY="sk-deepseek-rotated-22222222"\n')
    const rotatedScan = await Instance.provide({
      directory: project.path,
      fn: () => ProviderDiscovery.scan({ scope: "project", probe }),
    })
    const rotatedItem = rotatedScan.items.find((i) => i.providerID === "deepseek")!
    expect(rotatedItem.dismissed).toBe(false)
    expect(new Set([initialItem.fingerprint, rotatedItem.fingerprint]).size).toBe(2)

    // HTTP GET routes in project and global scopes return valid ProviderDiscoveryReport
    const projectGetRes = await Server.App().request("/provider/discovery?refresh=true", {
      headers: { "x-opencorvus-directory": project.path },
    })
    expect(projectGetRes.status).toBe(200)
    expect((await projectGetRes.json()) as ProviderDiscovery.Report).toMatchObject({
      scope: "project",
    })

    const globalGetRes = await Server.App().request("/global/providers/discovery?refresh=true")
    expect(globalGetRes.status).toBe(200)
    expect((await globalGetRes.json()) as ProviderDiscovery.Report).toMatchObject({
      scope: "global",
    })

    // Unknown activation target returns deterministic 400 ProviderDiscoveryTargetNotFoundError
    const badActivateRes = await Server.App().request("/global/providers/discovery/activate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ targetID: "cli:stale:nonexistent" }),
    })
    expect(badActivateRes.status).toBe(400)
    expect(await badActivateRes.json()).toMatchObject({
      name: "ProviderDiscoveryTargetNotFoundError",
      data: {
        targetID: "cli:stale:nonexistent",
      },
    })
  })
})

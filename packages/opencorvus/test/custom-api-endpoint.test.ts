import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { createServer, type Server as HttpServer } from "node:http"
import { readFile, rm, writeFile } from "node:fs/promises"
import path from "node:path"
import { Auth } from "@/auth"
import { Config } from "@/config/config"
import { Global } from "@/global"
import { Instance } from "@/project/instance"
import { Provider } from "@/provider/provider"
import { Server } from "@/server/server"
import { memoryProject } from "./fixture/memory"

const authPath = path.join(Global.Path.data, "auth.json")
let originalConfig: Config.Info
let originalAuth: Buffer | undefined
let project: Awaited<ReturnType<typeof memoryProject>>
let mockServer: HttpServer
let baseUrl = ""

interface ObservedRequest {
  method: string
  path: string
  authorization?: string
  anthropicKey?: string
  anthropicVersion?: string
  googleKey?: string
}

const observed: ObservedRequest[] = []

async function resetReaders() {
  Config.global.reset()
  await Config.state.resetAll()
  await Provider.resetAll()
}

beforeAll(async () => {
  originalConfig = await Config.getGlobal()
  originalAuth = await readFile(authPath).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return undefined
    throw error
  })
  project = await memoryProject("custom-api-endpoint")

  mockServer = createServer(async (req, res) => {
    const pathname = req.url ?? ""
    let bodyText = ""
    for await (const chunk of req) bodyText += chunk.toString()

    observed.push({
      method: req.method ?? "GET",
      path: pathname,
      authorization: req.headers.authorization ? String(req.headers.authorization) : undefined,
      anthropicKey: req.headers["x-api-key"] ? String(req.headers["x-api-key"]) : undefined,
      anthropicVersion: req.headers["anthropic-version"] ? String(req.headers["anthropic-version"]) : undefined,
      googleKey: req.headers["x-goog-api-key"] ? String(req.headers["x-goog-api-key"]) : undefined,
    })

    // 1. OpenAI-compatible keyless local endpoint (e.g. Ollama / vLLM / LM Studio)
    if (pathname === "/openai-compat/v1/models" && req.method === "GET") {
      res.writeHead(200, { "Content-Type": "application/json" })
      res.end(JSON.stringify({ data: [{ id: "qwen3-local:8b" }, { id: "llama3.3:70b" }] }))
      return
    }
    if (pathname === "/openai-compat/v1/chat/completions" && req.method === "POST") {
      const payload = JSON.parse(bodyText) as { model: string; stream?: boolean }
      const chunk = {
        id: "chatcmpl-local-1",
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

    // 2. Anthropic-compatible custom proxy endpoint (@ai-sdk/anthropic)
    if (pathname === "/anthropic-proxy/v1/models" && req.method === "GET") {
      if (req.headers["x-api-key"] !== "anthropic-custom-key" || req.headers["anthropic-version"] !== "2023-06-01") {
        res.writeHead(401, { "Content-Type": "application/json" })
        res.end(JSON.stringify({ error: { message: "Missing Anthropic headers" } }))
        return
      }
      res.writeHead(200, { "Content-Type": "application/json" })
      res.end(JSON.stringify({ data: [{ id: "claude-sonnet-4-5" }, { id: "claude-haiku-4-5" }] }))
      return
    }
    if (pathname === "/anthropic-proxy/v1/messages" && req.method === "POST") {
      if (req.headers["x-api-key"] !== "anthropic-custom-key") {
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
              id: "msg_custom_1",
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

    // 3. Google Gemini custom proxy endpoint (@ai-sdk/google)
    if (pathname === "/google-proxy/v1beta/models" && req.method === "GET") {
      if (req.headers["x-goog-api-key"] !== "google-custom-key") {
        res.writeHead(401, { "Content-Type": "application/json" })
        res.end(JSON.stringify({ error: { message: "Missing x-goog-api-key" } }))
        return
      }
      res.writeHead(200, { "Content-Type": "application/json" })
      res.end(
        JSON.stringify({
          models: [{ name: "models/gemini-2.5-pro" }, { name: "models/gemini-2.5-flash" }],
        }),
      )
      return
    }
    if (pathname.startsWith("/google-proxy/v1beta/models/") && pathname.includes(":streamGenerateContent")) {
      if (req.headers["x-goog-api-key"] !== "google-custom-key") {
        res.writeHead(401, { "Content-Type": "application/json" })
        res.end(JSON.stringify({ error: { message: "Invalid x-goog-api-key" } }))
        return
      }
      res.writeHead(200, { "Content-Type": "text/event-stream" })
      res.end(
        `data: ${JSON.stringify({
          candidates: [
            {
              content: { parts: [{ text: "OK" }], role: "model" },
              finishReason: "STOP",
              index: 0,
            },
          ],
          usageMetadata: { promptTokenCount: 4, candidatesTokenCount: 1, totalTokenCount: 5 },
        })}\n\n`,
      )
      return
    }

    res.writeHead(404, { "Content-Type": "application/json" })
    res.end(JSON.stringify({ error: { message: `Unexpected path ${pathname}` } }))
  })

  await new Promise<void>((resolve) => mockServer.listen(0, "127.0.0.1", resolve))
  const address = mockServer.address()
  if (!address || typeof address === "string") throw new Error("Mock endpoint server requires a bound port")
  baseUrl = `http://127.0.0.1:${address.port}`
})

afterAll(async () => {
  await Instance.disposeAll()
  await Config.writeGlobal(originalConfig)
  if (originalAuth === undefined) await rm(authPath, { force: true })
  else await writeFile(authPath, originalAuth, { mode: 0o600 })
  await resetReaders()
  await new Promise<void>((resolve, reject) => mockServer.close((error) => (error ? reject(error) : resolve())))
  await project[Symbol.asyncDispose]()
})

describe.serial("custom API endpoints across protocols and scopes", () => {
  test("keyless OpenAI-compatible custom endpoint supports discover, create, test, and delete in global scope", async () => {
    const api = `${baseUrl}/openai-compat/v1`

    // Discover models without an API key
    const discoverRes = await Server.App().request("/global/providers/discover-models", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ api, npm: "@ai-sdk/openai-compatible" }),
    })
    expect(discoverRes.status).toBe(200)
    expect(await discoverRes.json()).toEqual({
      ok: true,
      models: ["llama3.3:70b", "qwen3-local:8b"],
      count: 2,
    })

    // Save custom endpoint in global config
    const patchRes = await Server.App().request("/global/config", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        provider: {
          "local-ollama-test": {
            name: "Local Ollama Test",
            api,
            npm: "@ai-sdk/openai-compatible",
            env: [],
            models: {
              "qwen3-local:8b": { name: "qwen3-local:8b", tool_call: true },
            },
          },
        },
      }),
    })
    expect(patchRes.status).toBe(200)

    // Test connection streams via real @ai-sdk/openai-compatible without any API key
    const testRes = await Server.App().request("/global/providers/local-ollama-test/test", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ modelID: "qwen3-local:8b" }),
    })
    expect(testRes.status).toBe(200)
    expect(await testRes.json()).toMatchObject({
      ok: true,
      status: "connected",
      code: "connected",
      providerID: "local-ollama-test",
      modelID: "qwen3-local:8b",
      output: "OK",
    })

    // Delete custom endpoint cleanly
    const delRes = await Server.App().request("/global/providers/local-ollama-test", { method: "DELETE" })
    expect(delRes.status).toBe(200)
  })

  test("Anthropic-compatible custom endpoint discovers with Anthropic headers and passes live connection test in project scope", async () => {
    const api = `${baseUrl}/anthropic-proxy/v1`

    const discoverRes = await Server.App().request("/provider/discover-models", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-opencorvus-directory": project.path },
      body: JSON.stringify({
        api,
        apiKey: "anthropic-custom-key",
        npm: "@ai-sdk/anthropic",
      }),
    })
    expect(discoverRes.status).toBe(200)
    expect(await discoverRes.json()).toEqual({
      ok: true,
      models: ["claude-haiku-4-5", "claude-sonnet-4-5"],
      count: 2,
    })

    const patchRes = await Server.App().request("/config", {
      method: "PATCH",
      headers: { "Content-Type": "application/json", "x-opencorvus-directory": project.path },
      body: JSON.stringify({
        provider: {
          "custom-anthropic-proxy": {
            name: "Custom Anthropic Proxy",
            api,
            npm: "@ai-sdk/anthropic",
            env: [],
            models: {
              "claude-sonnet-4-5": { name: "claude-sonnet-4-5", tool_call: true },
            },
          },
        },
      }),
    })
    expect(patchRes.status).toBe(200)

    const authRes = await Server.App().request("/auth/custom-anthropic-proxy", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ type: "api", key: "anthropic-custom-key" }),
    })
    expect(authRes.status).toBe(200)

    const testRes = await Server.App().request("/provider/custom-anthropic-proxy/test", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-opencorvus-directory": project.path },
      body: JSON.stringify({ modelID: "claude-sonnet-4-5" }),
    })
    expect(testRes.status).toBe(200)
    expect(await testRes.json()).toMatchObject({
      ok: true,
      status: "connected",
      code: "connected",
      providerID: "custom-anthropic-proxy",
      modelID: "claude-sonnet-4-5",
      output: "OK",
    })

    await Server.App().request("/provider/custom-anthropic-proxy", {
      method: "DELETE",
      headers: { "x-opencorvus-directory": project.path },
    })
  })

  test("Google Gemini custom endpoint discovers with x-goog-api-key, strips models/ prefix, and passes live connection test", async () => {
    const api = `${baseUrl}/google-proxy/v1beta`

    const discoverRes = await Server.App().request("/global/providers/discover-models", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        api,
        apiKey: "google-custom-key",
        npm: "@ai-sdk/google",
      }),
    })
    expect(discoverRes.status).toBe(200)
    expect(await discoverRes.json()).toEqual({
      ok: true,
      models: ["gemini-2.5-flash", "gemini-2.5-pro"],
      count: 2,
    })

    const patchRes = await Server.App().request("/global/config", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        provider: {
          "custom-google-proxy": {
            name: "Custom Google Proxy",
            api,
            npm: "@ai-sdk/google",
            env: [],
            models: {
              "gemini-2.5-pro": { name: "gemini-2.5-pro", tool_call: true },
            },
          },
        },
      }),
    })
    expect(patchRes.status).toBe(200)

    await Auth.set("custom-google-proxy", { type: "api", key: "google-custom-key" })
    await Provider.resetAll()

    const testRes = await Server.App().request("/global/providers/custom-google-proxy/test", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ modelID: "gemini-2.5-pro" }),
    })
    expect(testRes.status).toBe(200)
    expect(await testRes.json()).toMatchObject({
      ok: true,
      status: "connected",
      code: "connected",
      providerID: "custom-google-proxy",
      modelID: "gemini-2.5-pro",
      output: "OK",
    })

    await Server.App().request("/global/providers/custom-google-proxy", { method: "DELETE" })
  })
})

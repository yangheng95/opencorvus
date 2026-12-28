// Shared PKCE S256 + local loopback OAuth callback helper integrated with OpenCorvus's
// bounded timeout and explicit listener disposal model.
// Synchronized from anomalyco/opencode packages/core/src/oauth/loopback.ts.

import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http"
import { OAUTH_AUTHORIZATION_TIMEOUT_MS } from "@/plugin/oauth-lifecycle"
import { OauthCallbackPage } from "./oauth-page"
import { parsePastedOAuthRedirect } from "./oauth-redirect"

interface PkcePair {
  verifier: string
  challenge: string
}

interface LoopbackCallbackReceived {
  code: string
  params: URLSearchParams
  response?: ServerResponse
}

function randomBase64Url(bytes = 32): string {
  return Buffer.from(crypto.getRandomValues(new Uint8Array(bytes))).toString("base64url")
}

async function generatePkce(): Promise<PkcePair> {
  const verifier = randomBase64Url(32)
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))
  const challenge = Buffer.from(digest).toString("base64url")
  return { verifier, challenge }
}

function answerLoopbackResponse(
  response: ServerResponse | undefined,
  provider: string,
  error?: string,
): void {
  if (!response || response.writableEnded) return
  if (error) {
    response.writeHead(400, { "Content-Type": "text/html; charset=utf-8" })
    response.end(OauthCallbackPage.error(error, { provider }))
    return
  }
  response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" })
  response.end(OauthCallbackPage.success({ provider }))
}

async function listenLoopbackServer(input: {
  host?: string
  port?: number
  handler: (request: IncomingMessage, response: ServerResponse) => void
}): Promise<{ server: Server; port: number }> {
  const host = input.host ?? "127.0.0.1"
  const requestedPort = input.port ?? 0
  const server = createServer(input.handler)
  await new Promise<void>((resolve, reject) => {
    const onError = (error: Error) => {
      server.removeListener("error", onError)
      if (server.listening) server.close()
      reject(error)
    }
    server.once("error", onError)
    server.listen(requestedPort, host, () => {
      server.removeListener("error", onError)
      resolve()
    })
  })
  const address = server.address()
  if (!address || typeof address === "string") {
    server.close()
    throw new Error("OAuth loopback server did not bind a TCP port")
  }
  return { server, port: address.port }
}

async function closeLoopbackServer(server: Server): Promise<void> {
  if (!server.listening) return
  await new Promise<void>((resolve) => {
    server.closeAllConnections?.()
    server.close(() => resolve())
  })
}

export const OAUTH_EXCHANGE_TIMEOUT_MS = 15_000

interface LoopbackCodeFlowOptions {
  provider: string
  host?: string
  port?: number
  path?: string
  timeoutMs?: number
  exchangeTimeoutMs?: number
  /** Ignore requests whose state doesn't match (e.g., stale tabs/prefetch) instead of failing the flow. */
  ignoreStateMismatch?: boolean
  error?: (params: URLSearchParams, state: string) => string | undefined
  cancelled?: (params: URLSearchParams, state: string) => boolean
}

interface LoopbackCodeFlow {
  port: number
  redirect: string
  state: string
  verifier: string
  challenge: string
  signal: AbortSignal
  waitForCode(): Promise<LoopbackCallbackReceived>
  submit(pastedUrl: string): void
  runExchange<T>(exchange: (received: LoopbackCallbackReceived) => Promise<T>): Promise<T>
  dispose(): Promise<void>
}

async function openLoopbackCodeFlow(options: LoopbackCodeFlowOptions): Promise<LoopbackCodeFlow> {
  const host = options.host ?? "127.0.0.1"
  const callbackPath = options.path ?? "/callback"
  const timeoutMs = options.timeoutMs ?? OAUTH_AUTHORIZATION_TIMEOUT_MS
  const pkce = await generatePkce()
  const state = randomBase64Url(32)
  const controller = new AbortController()

  let settled = false
  let pendingResponse: ServerResponse | undefined
  let exchangeTimer: ReturnType<typeof setTimeout> | undefined
  let resolveCode!: (value: LoopbackCallbackReceived) => void
  let rejectCode!: (error: Error) => void

  const codePromise = new Promise<LoopbackCallbackReceived>((resolve, reject) => {
    resolveCode = resolve
    rejectCode = reject
  })
  void codePromise.catch(() => undefined)

  const settleSuccess = (received: LoopbackCallbackReceived): boolean => {
    if (settled) return false
    settled = true
    clearTimeout(timer)
    pendingResponse = received.response
    resolveCode(received)
    return true
  }

  const settleError = (error: Error): boolean => {
    if (settled) return false
    settled = true
    clearTimeout(timer)
    controller.abort(error)
    rejectCode(error)
    return true
  }

  const timer = setTimeout(() => {
    settleError(new Error(`${options.provider} authorization timed out`))
  }, timeoutMs)
  timer.unref?.()

  const { server, port } = await listenLoopbackServer({
    host,
    port: options.port ?? 0,
    handler: (request, response) => {
      const url = new URL(request.url ?? "/", `http://${host}`)
      if (request.method !== "GET" || url.pathname !== callbackPath) {
        response.writeHead(404).end("Not found")
        return
      }
      const params = url.searchParams
      const stateMatches = params.get("state") === state
      if (!stateMatches && options.ignoreStateMismatch) {
        response.writeHead(400, { "Content-Type": "text/html; charset=utf-8" })
        response.end(OauthCallbackPage.error("Invalid OAuth state", { provider: options.provider }))
        return
      }

      const customError = options.error?.(params, state)
      const isCancelled = options.cancelled
        ? options.cancelled(params, state)
        : stateMatches && params.get("error") === "access_denied"
      const defaultError = !stateMatches
        ? "Invalid OAuth state"
        : (params.get("error_description") ?? params.get("error") ?? (!params.get("code")?.trim() ? "Missing authorization code" : undefined))
      const errorMessage = options.error ? customError : defaultError

      if (errorMessage) {
        response.writeHead(400, { "Content-Type": "text/html; charset=utf-8" })
        response.end(
          isCancelled
            ? OauthCallbackPage.cancelled({ provider: options.provider })
            : OauthCallbackPage.error(errorMessage, { provider: options.provider }),
        )
        settleError(new Error(errorMessage))
        return
      }

      const code = params.get("code")!.trim()
      if (!settleSuccess({ code, params, response })) {
        response.writeHead(409).end("OAuth callback already received")
      }
    },
  })

  const redirect = `http://${host}:${port}${callbackPath}`

  return {
    port,
    redirect,
    state,
    verifier: pkce.verifier,
    challenge: pkce.challenge,
    signal: controller.signal,
    waitForCode: () => codePromise,
    submit(pastedUrl: string) {
      const parsed = parsePastedOAuthRedirect(pastedUrl, state)
      if ("error" in parsed) {
        settleError(new Error(parsed.error))
        return
      }
      const customError = options.error?.(parsed.params, state)
      if (customError) {
        settleError(new Error(customError))
        return
      }
      settleSuccess({ code: parsed.code, params: parsed.params })
    },
    async runExchange<T>(exchange: (received: LoopbackCallbackReceived) => Promise<T>): Promise<T> {
      const received = await codePromise
      const exchangeTimeoutMs = options.exchangeTimeoutMs ?? OAUTH_EXCHANGE_TIMEOUT_MS
      let rejectTimeout!: (error: Error) => void
      const timeoutPromise = new Promise<never>((_resolve, reject) => {
        rejectTimeout = reject
      })
      void timeoutPromise.catch(() => undefined)
      exchangeTimer = setTimeout(() => {
        const timeoutError = new Error(`${options.provider} token exchange timed out`)
        controller.abort(timeoutError)
        rejectTimeout(timeoutError)
      }, exchangeTimeoutMs)
      exchangeTimer.unref?.()
      try {
        const result = await Promise.race([exchange(received), timeoutPromise])
        answerLoopbackResponse(received.response, options.provider)
        return result
      } catch (error) {
        const message = error instanceof Error ? error.message : `${options.provider} authorization failed`
        answerLoopbackResponse(received.response, options.provider, message)
        throw error
      } finally {
        clearTimeout(exchangeTimer)
        exchangeTimer = undefined
      }
    },
    async dispose() {
      clearTimeout(timer)
      if (exchangeTimer) {
        clearTimeout(exchangeTimer)
        exchangeTimer = undefined
        controller.abort(new Error(`${options.provider} authorization cancelled`))
      }
      if (!settled) {
        settleError(new Error(`${options.provider} authorization cancelled`))
      }
      if (pendingResponse && !pendingResponse.writableEnded) {
        pendingResponse.destroy()
      }
      await closeLoopbackServer(server)
    },
  }
}

export const OauthLoopback = {
  random: randomBase64Url,
  pkce: generatePkce,
  answer: answerLoopbackResponse,
  listen: listenLoopbackServer,
  close: closeLoopbackServer,
  codeFlow: openLoopbackCodeFlow,
}

import { encodeBasicAuthHeader } from "@opencorvus-ai/util/base64"
import { Flag } from "@/flag/flag"

export const IN_PROCESS_BASE_URL = "http://opencorvus.internal"

type InProcessServerApp = {
  fetch(request: Request): Response | Promise<Response>
}

let installedServerApp: InProcessServerApp | undefined

export function installInProcessServerApp(app: InProcessServerApp): void {
  if (installedServerApp && installedServerApp !== app) {
    throw new Error("In-process server app is already installed")
  }
  installedServerApp = app
}

function serverApp(): InProcessServerApp {
  if (!installedServerApp) throw new Error("In-process server app is not installed")
  return installedServerApp
}

function serverAuthorizationHeader() {
  const password = Flag.OPENCORVUS_SERVER_PASSWORD
  if (!password) return undefined
  const username = Flag.OPENCORVUS_SERVER_USERNAME ?? "opencorvus"
  return encodeBasicAuthHeader(username, password)
}

export function createInProcessRequest(
  input: RequestInfo | URL,
  init?: RequestInit,
  authorization = serverAuthorizationHeader(),
) {
  const request = new Request(input, init)
  if (!authorization) return request
  if (request.headers.has("authorization") || request.headers.has("Authorization")) return request
  request.headers.set("Authorization", authorization)
  return request
}

export function createInProcessFetch(input?: { authorization?: string }) {
  return (async (request: RequestInfo | URL, init?: RequestInit) => {
    return serverApp().fetch(createInProcessRequest(request, init, input?.authorization))
  }) as typeof globalThis.fetch
}

// Pasted OAuth redirect URL parsing for headless, remote, SSH, or container sign-in flows.
// Synchronized from anomalyco/opencode packages/core/src/oauth/redirect.ts.

export type PastedOAuthRedirect =
  | {
      url: URL
      params: URLSearchParams
      code: string
    }
  | {
      url: URL
      params: URLSearchParams
      error: string
    }

/**
 * Parse a redirect URL pasted from a browser address bar when the browser cannot reach
 * this machine's local loopback callback listener.
 *
 * Throws on malformed URL, state mismatch, or missing code so the caller can reject only
 * the invalid paste while keeping the pending sign-in alive. Returns `{ error }` when the
 * provider itself redirected with an OAuth error matching `state`.
 */
export function parsePastedOAuthRedirect(text: string, expectedState: string): PastedOAuthRedirect {
  let url: URL
  try {
    url = new URL(text.trim())
  } catch {
    throw new Error("Paste the full URL from the browser's address bar")
  }
  const params = url.searchParams
  if (params.get("state") !== expectedState) {
    throw new Error("This URL belongs to a different sign-in")
  }
  const error = params.get("error_description") ?? params.get("error")
  if (error) {
    return { url, params, error }
  }
  const code = params.get("code")?.trim()
  if (!code) {
    throw new Error("The URL does not contain an authorization code")
  }
  return { url, params, code }
}

export const OauthRedirect = {
  parse: parsePastedOAuthRedirect,
}

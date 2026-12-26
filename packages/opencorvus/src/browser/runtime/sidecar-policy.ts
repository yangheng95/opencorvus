import { createBrowserNetworkPolicy } from "../network-policy"

/** Shared between the host and isolated browser Node processes. Keep this
 * function closed over its arguments so the serialized policy is identical. */
export function classifyBrowserFailure(event: "response" | "requestfailed" | "pageerror", url: string, status = 0) {
  if (event === "pageerror") return "page_error"
  try {
    if (new URL(url).pathname === "/favicon.ico") return undefined
  } catch {
    // Malformed URLs remain observable failures.
  }
  if (event === "requestfailed") return "request_failed"
  return status >= 400 && status < 600 ? "http_error" : undefined
}

export const BROWSER_FAILURE_PRELUDE = String.raw`
const browserFailure = ${classifyBrowserFailure.toString()};
function isBrowserImplicitAssetRequest(url) {
  return !browserFailure("requestfailed", url);
}
function isResourceLoadConsoleError(text) {
  return String(text || "").trimStart().startsWith("Failed to load resource:");
}
`

/** Webpage extraction and interaction capture narrow failures to same-origin
 * critical resources. Navigation responses are classified by their caller. */
export function webpageSidecarPolicy(stage: "runtime-state capture" | "URL extraction") {
  return String.raw`
const stage = ${JSON.stringify(stage)};
const { isPublicWebpageUrl } = (${createBrowserNetworkPolicy.toString()})();
async function configureResearchNetwork(context, url) {
  if (!isPublicWebpageUrl(url)) throw new Error("A public HTTP(S) webpage is required");
  await context.route("**/*", route =>
    isPublicWebpageUrl(route.request().url()) ? route.continue() : route.abort("blockedbyclient"));
  await context.routeWebSocket("**/*", socket => {
    const target = new URL(socket.url());
    target.protocol = target.protocol === "wss:" ? "https:" : "http:";
    if (isPublicWebpageUrl(target.href)) socket.connectToServer();
    else return socket.close({code: 1008, reason: "Private network"});
  });
}
function opencorvusActivityLabel(event, payload) {
  if (payload && typeof payload.url === "function") return event + " " + payload.url();
  if (payload && typeof payload.message === "function") return event + " " + payload.message();
  if (payload && typeof payload.text === "function") return event + " " + payload.text();
  if (payload && typeof payload.errorText === "string") return event + " " + payload.errorText;
  return event;
}

${BROWSER_FAILURE_PRELUDE}
function opencorvusRequestUrl(payload) {
  const request = payload && typeof payload.request === "function" ? payload.request() : payload;
  if (request && typeof request.url === "function") return request.url();
  if (payload && typeof payload.url === "function") return payload.url();
  return "";
}

function opencorvusResourceType(payload) {
  const request = payload && typeof payload.request === "function" ? payload.request() : payload;
  return request && typeof request.resourceType === "function" ? request.resourceType() : "";
}

function opencorvusUrlScope(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol === "file:") return "file:";
    if (parsed.origin && parsed.origin !== "null") return parsed.origin;
    return "";
  } catch {
    return "";
  }
}

function opencorvusIsSameOrigin(pageUrl, rawUrl) {
  const pageScope = opencorvusUrlScope(pageUrl);
  const requestScope = opencorvusUrlScope(rawUrl);
  return Boolean(pageScope && requestScope && pageScope === requestScope);
}

function opencorvusIsPrimaryNavigationRequest(payload) {
  const request = payload && typeof payload.request === "function" ? payload.request() : payload;
  return Boolean(request && typeof request.isNavigationRequest === "function" && request.isNavigationRequest());
}

function opencorvusIsCriticalPageRequestFailure(pageUrl, payload) {
  const url = opencorvusRequestUrl(payload);
  if (isBrowserImplicitAssetRequest(url)) return false;
  if (opencorvusIsPrimaryNavigationRequest(payload)) return true;
  if (!opencorvusIsSameOrigin(pageUrl, url)) return false;
  const type = opencorvusResourceType(payload);
  return (
    type === "document" ||
    type === "script" ||
    type === "stylesheet" ||
    type === "xhr" ||
    type === "fetch" ||
    type === "image" ||
    type === "media" ||
    type === "font"
  );
}

function opencorvusErrorStack(error) {
  if (error && typeof error.stack === "string") return error.stack;
  if (error && typeof error.message === "string") return error.message;
  return String(error || "");
}

function opencorvusIsSameOriginPageError(pageUrl, error) {
  const stack = opencorvusErrorStack(error);
  const scope = opencorvusUrlScope(pageUrl);
  return Boolean(scope && stack.includes(scope));
}

async function opencorvusWithBrowserInactivity(page, pageUrl, label, inactivityTimeoutMs, action) {
  let settled = false;
  let lastActivity = "start";
  let timer;
  let rejectInactive;
  let rejectFailure;
  const listeners = [];
  const inactive = new Promise((_, reject) => {
    rejectInactive = reject;
  });
  const failurePromise = new Promise((_, reject) => {
    rejectFailure = reject;
  });
  const clearTimer = () => {
    if (timer) clearTimeout(timer);
    timer = undefined;
  };
  const reset = (source) => {
    if (settled) return;
    lastActivity = source;
    clearTimer();
    timer = setTimeout(() => {
      rejectInactive(new Error(label + " browser inactive for " + inactivityTimeoutMs + "ms after " + lastActivity));
    }, inactivityTimeoutMs);
  };
  const fail = (source) => {
    if (settled) return;
    rejectFailure(new Error(label + " Browser failures before " + stage + ": " + source));
  };
  const on = (event, handler) => {
    page.on(event, handler);
    listeners.push([event, handler]);
  };
  on("console", (payload) => {
    reset(opencorvusActivityLabel("console", payload));
  });
  on("response", (payload) => {
    const status = typeof payload.status === "function" ? payload.status() : 0;
    if (
      browserFailure("response", payload.url(), status) &&
      !opencorvusIsPrimaryNavigationRequest(payload) &&
      opencorvusIsCriticalPageRequestFailure(pageUrl, payload)
    ) {
      fail(opencorvusActivityLabel("response", payload) + " HTTP " + status);
      return;
    }
    reset(opencorvusActivityLabel("response", payload));
  });
  on("requestfailed", (payload) => {
    if (opencorvusIsCriticalPageRequestFailure(pageUrl, payload)) {
      fail(opencorvusActivityLabel("requestfailed", payload));
      return;
    }
    reset(opencorvusActivityLabel("requestfailed", payload));
  });
  on("pageerror", (payload) => {
    if (opencorvusIsSameOriginPageError(pageUrl, payload)) {
      fail(opencorvusActivityLabel("pageerror", payload));
      return;
    }
    reset(opencorvusActivityLabel("pageerror", payload));
  });
  reset("start");
  try {
    return await Promise.race([action(), inactive, failurePromise]);
  } finally {
    settled = true;
    clearTimer();
    for (const [event, handler] of listeners) page.off(event, handler);
  }
}

`
}

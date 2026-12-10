/**
 * Shared Node Playwright sidecar prelude used by Browser Preview evidence
 * capture, region comparison, and scroll-slice comparison scripts.
 *
 * Kept as a single source of truth so activity labeling, implicit asset
 * filtering, inactivity timeouts, and page-size measurement never drift across
 * the three sidecar entrypoints.
 */
export const BROWSER_PREVIEW_SIDECAR_PRELUDE = String.raw`
function isBrowserImplicitAssetRequest(rawUrl) {
  try {
    return new URL(rawUrl).pathname === "/favicon.ico";
  } catch {
    return false;
  }
}

function isResourceLoadConsoleError(text) {
  return String(text || "").trimStart().startsWith("Failed to load resource:");
}

function browserActivityLabel(event, payload) {
  if (payload && typeof payload.url === "function") return event + " " + payload.url();
  if (payload && typeof payload.message === "function") return event + " " + payload.message();
  if (payload && typeof payload.message === "string") return event + " " + payload.message;
  if (payload && typeof payload.text === "function") return event + " " + payload.text();
  if (payload && typeof payload.text === "string") return event + " " + payload.text;
  if (payload && typeof payload.errorText === "string") return event + " " + payload.errorText;
  return event;
}

function taggedBrowserInactivityError(message) {
  const error = new Error(message);
  error.opencorvusBrowserInactivity = true;
  return error;
}

async function withBrowserInactivity(page, label, inactivityTimeoutMs, action, options) {
  const failOnBrowserFailure = !options || options.failOnBrowserFailure !== false;
  const failureStage = (options && options.failureStage) || "evidence capture";
  let settled = false;
  let lastActivity = "start";
  let timer;
  let rejectInactive;
  let rejectFailure;
  const listeners = [];
  const inactive = new Promise((_, reject) => {
    rejectInactive = reject;
  });
  const browserFailure = failOnBrowserFailure
    ? new Promise((_, reject) => {
        rejectFailure = reject;
      })
    : null;
  const clearTimer = () => {
    if (timer) clearTimeout(timer);
    timer = undefined;
  };
  const reset = (source) => {
    if (settled) return;
    lastActivity = source;
    clearTimer();
    timer = setTimeout(() => {
      rejectInactive(
        taggedBrowserInactivityError(label + " browser inactive for " + inactivityTimeoutMs + "ms after " + lastActivity),
      );
    }, inactivityTimeoutMs);
  };
  const fail = (source) => {
    if (settled || !rejectFailure) return;
    rejectFailure(new Error(label + " browser failure before " + failureStage + ": " + source));
  };
  const on = (event, handler) => {
    page.on(event, handler);
    listeners.push([event, handler]);
  };
  on("console", (payload) => reset(browserActivityLabel("console", payload)));
  on("response", (payload) => {
    const status = typeof payload.status === "function" ? payload.status() : 0;
    const url = typeof payload.url === "function" ? payload.url() : "";
    if (status >= 400 && status < 600) {
      if (isBrowserImplicitAssetRequest(url)) return;
      if (failOnBrowserFailure) {
        fail(browserActivityLabel("response", payload) + " HTTP " + status);
        return;
      }
    }
    reset(browserActivityLabel("response", payload));
  });
  if (failOnBrowserFailure) {
    on("requestfailed", (payload) => {
      const url = typeof payload.url === "function" ? payload.url() : "";
      if (isBrowserImplicitAssetRequest(url)) return;
      fail(browserActivityLabel("requestfailed", payload));
    });
    on("pageerror", (payload) => fail(browserActivityLabel("pageerror", payload)));
  }
  reset("start");
  try {
    return await Promise.race(browserFailure ? [action(), inactive, browserFailure] : [action(), inactive]);
  } finally {
    settled = true;
    clearTimer();
    for (const [event, handler] of listeners) page.off(event, handler);
  }
}

async function collectPageSize(page) {
  return page.evaluate(() => {
    const root = document.documentElement;
    const body = document.body;
    const width = Math.max(
      window.innerWidth,
      root ? root.scrollWidth : 0,
      body ? body.scrollWidth : 0,
      root ? root.offsetWidth : 0,
      body ? body.offsetWidth : 0,
    );
    const height = Math.max(
      window.innerHeight,
      root ? root.scrollHeight : 0,
      body ? body.scrollHeight : 0,
      root ? root.offsetHeight : 0,
      body ? body.offsetHeight : 0,
    );
    return { width, height };
  });
}
`

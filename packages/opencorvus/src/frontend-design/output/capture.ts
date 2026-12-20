import { BROWSER_FAILURE_PRELUDE } from "@/browser/runtime/sidecar-policy"
import { type VisualEvidenceCaptureMode } from "./model"
import { BrowserRuntime } from "@/browser/runtime"
import { pathToFileURL } from "node:url"
import { runTaskBrowserNodeSidecar } from "@/browser/runtime/node-executor"
import { createHash } from "node:crypto"

const StaticHtmlScreenshotScript = String.raw`
${BROWSER_FAILURE_PRELUDE}
const { chromium } = require(process.argv[3]);

function opencorvusActivityLabel(event, payload) {
  if (payload && typeof payload.url === "function") return event + " " + payload.url();
  if (payload && typeof payload.message === "function") return event + " " + payload.message();
  if (payload && typeof payload.message === "string") return event + " " + payload.message;
  if (payload && typeof payload.text === "function") return event + " " + payload.text();
  if (payload && typeof payload.text === "string") return event + " " + payload.text;
  if (payload && typeof payload.errorText === "string") return event + " " + payload.errorText;
  return event;
}

function opencorvusTaggedInactivityError(message) {
  const error = new Error(message);
  error.opencorvusBrowserInactivity = true;
  return error;
}

function opencorvusIsBrowserInactivityError(error) {
  return Boolean(error && error.opencorvusBrowserInactivity === true);
}

function opencorvusTaggedPageValidationError(message) {
  const error = new Error(message);
  error.opencorvusPageValidation = true;
  return error;
}

function installOpencorvusBrowserFailureTracker(page, label) {
  const failures = [];
  const listeners = [];
  const record = (source) => {
    if (!failures.includes(source)) failures.push(source);
  };
  const on = (event, handler) => {
    page.on(event, handler);
    listeners.push([event, handler]);
  };
  on("response", (payload) => {
    const status = typeof payload.status === "function" ? payload.status() : 0;
    if (browserFailure("response", payload.url(), status)) record(opencorvusActivityLabel("response", payload) + " HTTP " + status);
  });
  on("requestfailed", (payload) => browserFailure("requestfailed", payload.url()) && record(opencorvusActivityLabel("requestfailed", payload)));
  on("pageerror", (payload) => record(opencorvusActivityLabel("pageerror", payload)));
  return {
    assertNoFailures(stage) {
      if (failures.length > 0) throw opencorvusTaggedPageValidationError(label + " browser failure before " + stage + ": " + failures.join("; "));
    },
    dispose() {
      for (const [event, handler] of listeners) page.off(event, handler);
    },
  };
}

async function opencorvusWithBrowserInactivity(page, label, inactivityTimeoutMs, action) {
  let settled = false;
  let lastActivity = "start";
  let timer;
  let rejectInactive;
  const listeners = [];
  const inactive = new Promise((_, reject) => {
    rejectInactive = reject;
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
      rejectInactive(opencorvusTaggedInactivityError(label + " browser inactive for " + inactivityTimeoutMs + "ms after " + lastActivity));
    }, inactivityTimeoutMs);
  };
  const fail = (source) => {
    if (settled) return;
    lastActivity = source;
    clearTimer();
    rejectInactive(opencorvusTaggedPageValidationError(label + " browser failure before evidence capture: " + source));
  };
  const on = (event, handler) => {
    page.on(event, handler);
    listeners.push([event, handler]);
  };
  on("console", (payload) => reset(opencorvusActivityLabel("console", payload)));
  on("response", (payload) => {
    const status = typeof payload.status === "function" ? payload.status() : 0;
    if (browserFailure("response", payload.url(), status)) {
      fail(opencorvusActivityLabel("response", payload) + " HTTP " + status);
      return;
    }
    reset(opencorvusActivityLabel("response", payload));
  });
  on("requestfailed", (payload) => browserFailure("requestfailed", payload.url()) && fail(opencorvusActivityLabel("requestfailed", payload)));
  on("pageerror", (payload) => fail(opencorvusActivityLabel("pageerror", payload)));
  reset("start");
  try {
    return await Promise.race([action(), inactive]);
  } finally {
    settled = true;
    clearTimer();
    for (const [event, handler] of listeners) page.off(event, handler);
  }
}

function decodePayload() {
  const raw = Buffer.from(process.argv[2], "base64").toString("utf8");
  return JSON.parse(raw);
}

(async () => {
  const payload = decodePayload();
  let browser;
  try {
    browser = await chromium.launch(payload.launchOptions);
    const page = await browser.newPage({
      viewport: { width: payload.viewport.width, height: payload.viewport.height },
      deviceScaleFactor: 1,
    });
    const browserFailures = installOpencorvusBrowserFailureTracker(page, "static HTML screenshot");
    let bytes;
    try {
      await opencorvusWithBrowserInactivity(
        page,
        "navigate " + payload.url,
        payload.timeoutMs,
        () => page.goto(payload.url, { waitUntil: "domcontentloaded", timeout: 0 }),
      );
      await opencorvusWithBrowserInactivity(
        page,
        "networkidle " + payload.url,
        Math.min(5000, payload.timeoutMs),
        () => page.waitForLoadState("networkidle", { timeout: 0 }),
      ).catch((error) => {
        if (opencorvusIsBrowserInactivityError(error)) return undefined;
        throw error;
      });
      browserFailures.assertNoFailures("evidence capture");
      bytes = await page.screenshot({ type: "png", fullPage: payload.captureMode === "full_page" });
      browserFailures.assertNoFailures("evidence capture");
    } finally {
      browserFailures.dispose();
    }
    process.stdout.write(JSON.stringify({ ok: true, screenshotBase64: bytes.toString("base64") }));
  } catch (error) {
    process.stdout.write(JSON.stringify({
      ok: false,
      kind: error && error.opencorvusPageValidation === true ? "page_validation" : "toolchain",
      error: error instanceof Error ? error.message : String(error),
    }));
  } finally {
    if (browser) await browser.close().catch(() => {});
  }
})();
`

export async function renderVisualHtmlSkeletonScreenshotForValidation(input: {
  processIdentity: Readonly<{ taskID: string; cwd: string }>
  entrypointFile: string
  viewport: { width: number; height: number }
  captureMode: VisualEvidenceCaptureMode
  locationHash?: string
  timeoutMs?: number
}): Promise<Buffer> {
  const timeoutMs = input.timeoutMs ?? 60_000
  const executablePath = await BrowserRuntime.findBrowserExecutable()
  const url = pathToFileURL(input.entrypointFile)
  url.hash = input.locationHash ?? ""
  const sidecar = await runTaskBrowserNodeSidecar<
    { ok: true; screenshotBase64: string } | { ok: false; kind: "toolchain" | "page_validation"; error: string }
  >(input.processIdentity, {
    script: StaticHtmlScreenshotScript,
    payload: {
      launchOptions: BrowserRuntime.launchOptions({ executablePath, headless: true, timeoutMs }),
      timeoutMs,
      url: url.href,
      viewport: input.viewport,
      captureMode: input.captureMode,
    },
    inactivityTimeoutMs: timeoutMs + 10_000,
    label: "frontend visual baseline static render",
  })
  if (!sidecar.result.ok) {
    if (sidecar.result.kind === "page_validation") {
      throw new FrontendVisualEvidencePageValidationError(sidecar.result.error)
    }
    throw new Error(`frontend visual baseline static render failed: ${sidecar.result.error}`)
  }
  return Buffer.from(sidecar.result.screenshotBase64, "base64")
}

export class FrontendVisualEvidencePageValidationError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "FrontendVisualEvidencePageValidationError"
  }
}

export function frontendVisualEvidencePageValidationFailureResult(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  return JSON.stringify({
    ok: false,
    error: {
      code: "frontend_visual_evidence_page_validation_failed",
      message,
      retry: "correct_page_then_retry",
      next: "Correct the reported page, request, or runtime defect, then retry capture. This is page validation evidence, not a renderer-toolchain outage.",
    },
  })
}

export function frontendVisualEvidenceToolchainFailureResult(error: unknown): string {
  const name = error instanceof Error ? error.name : "Error"
  const message = error instanceof Error ? error.message : String(error)
  const signature = createHash("sha256").update(`${name}\0${message}`, "utf8").digest("hex").slice(0, 16)
  return JSON.stringify({
    ok: false,
    error: {
      code: "frontend_visual_evidence_toolchain_unavailable",
      signature,
      message,
      retry: "retry_once_after_concrete_correction",
      next: "Retry only after one concrete input or toolchain correction. If the same signature returns again, preserve the current design facts, record the blocker, and finish the Turn so partial/domain-incomplete settlement can proceed. Do not install renderer dependencies into the user project or inspect private Host binaries.",
    },
  })
}

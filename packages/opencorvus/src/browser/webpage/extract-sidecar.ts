import { webpageSidecarPolicy } from "@/browser/runtime/sidecar-policy"
import { BrowserRuntime } from "@/browser/runtime"
import { BrowserNodeSidecarError, runTaskBrowserNodeSidecar } from "@/browser/runtime/node-executor"
import type { browserExtract } from "./extract-dom"

type NodeExtractInput = {
  url: string
  viewport: { width: number; height: number }
  scopeSelector: string | null
  waitMs: number
  noScreenshots: boolean
  captureHtml: boolean
  launchOptions: ReturnType<typeof BrowserRuntime.launchOptions>
  nodeExecutable: string
  playwrightRequirePath: string
  navigationTimeoutMs: number
  browserProxy?: BrowserRuntime.BrowserProxyConfig
  browserExtractSource: string
  maxDepth: number
  maxChildren: number
  maxTextLen: number
  styleProps: string[]
  skipTags: string[]
}

type NodeExtractResult =
  | {
      ok: true
      title: string
      screenshotUrl: string
      screenshotAboveFold?: string
      html?: string
      result: ReturnType<typeof browserExtract>
    }
  | {
      ok: false
      phase: "launch" | "navigate" | "evaluate" | "screenshot" | "close"
      message: string
      status?: number
      stack?: string
    }

export async function extractPageViaNode(
  processIdentity: Readonly<{ taskID: string; cwd: string }>,
  input: NodeExtractInput,
  signal?: AbortSignal,
): Promise<NodeExtractResult> {
  const inactivityTimeoutMs = input.launchOptions.timeout + input.navigationTimeoutMs + input.waitMs + 30_000
  try {
    const run = await runTaskBrowserNodeSidecar<NodeExtractResult>(processIdentity, {
      runtime: {
        nodeExecutable: input.nodeExecutable,
        playwrightRequirePath: input.playwrightRequirePath,
        packaged: false,
      },
      script: NODE_EXTRACT_SCRIPT,
      payload: input,
      inactivityTimeoutMs,
      signal,
      label: "Node webpage extract",
    })
    if (run.exitCode !== 0 && run.result.ok) {
      return {
        ok: false,
        phase: "evaluate",
        message: `Node webpage extract exited with ${run.signal ?? run.exitCode}. stderr=${run.stderr.trim()}`,
      }
    }
    return run.result
  } catch (error) {
    if (error instanceof BrowserNodeSidecarError && error.kind === "aborted") throw error
    signal?.throwIfAborted()
    return {
      ok: false,
      phase: error instanceof BrowserNodeSidecarError && error.kind === "invalid_json" ? "evaluate" : "launch",
      message: error instanceof Error ? error.message : String(error),
      stack: error instanceof Error ? error.stack : undefined,
    }
  }
}

const NODE_EXTRACT_SCRIPT = String.raw`
const { chromium } = require(process.argv[3]);

${webpageSidecarPolicy("URL extraction")}

async function main() {
  const input = JSON.parse(Buffer.from(process.argv[2], "base64").toString("utf8"));
  let browser;
  let phase = "launch";
  try {
    browser = await chromium.launch(input.launchOptions);
    const context = await browser.newContext({
      viewport: input.viewport,
      ...(input.browserProxy ? { proxy: input.browserProxy } : {}),
      userAgent:
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
      extraHTTPHeaders: { "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8" },
    });
    const page = await context.newPage();
    const browserFailures = [];
    const assertNoBrowserFailures = (stage) => {
      if (browserFailures.length > 0) {
        throw new Error("Browser failures before URL extraction " + stage + ": " + browserFailures.join("; "));
      }
    };
    page.on("response", (res) => {
      const status = res.status();
      if (
        browserFailure("response", res.url(), status) &&
        !opencorvusIsPrimaryNavigationRequest(res) &&
        opencorvusIsCriticalPageRequestFailure(input.url, res)
      ) {
        browserFailures.push("response " + res.url() + " HTTP " + status);
      }
    });
    page.on("requestfailed", (req) => {
      if (opencorvusIsCriticalPageRequestFailure(input.url, req)) {
        browserFailures.push("requestfailed " + req.url() + " " + (req.failure()?.errorText || "request failed"));
      }
    });
    page.on("pageerror", (error) => {
      if (opencorvusIsSameOriginPageError(input.url, error)) {
        browserFailures.push("pageerror " + (error && error.message ? error.message : String(error)));
      }
    });

    phase = "navigate";
    const response = await opencorvusWithBrowserInactivity(
      page,
      input.url,
      "navigate " + input.url,
      input.navigationTimeoutMs,
      () => page.goto(input.url, { waitUntil: "domcontentloaded", timeout: 0 }),
    );
    await opencorvusWithBrowserInactivity(
      page,
      input.url,
      "networkidle " + input.url,
      Math.min(5000, input.navigationTimeoutMs),
      () => page.waitForLoadState("networkidle", { timeout: 0 }),
    ).catch(() => undefined);
    const status = response ? response.status() : 0;
    if (status === 401 || status === 403) {
      return { ok: false,
        phase,
        status,
        message: "HTTP " + status + ": site denied access — provide a pre-extracted url-data.json instead",
      };
    }
    if (status === 429) {
      return { ok: false,
        phase,
        status,
        message: "HTTP 429: site is throttling — retry later",
      };
    }
    if (status >= 400) {
      return { ok: false,
        phase,
        status,
        message: "HTTP " + status + ": URL extraction requires a successful page response",
      };
    }
    assertNoBrowserFailures("navigation");

    await new Promise((resolve) => setTimeout(resolve, input.waitMs));
    assertNoBrowserFailures("wait");
    const title = await page.title();

    phase = "evaluate";
    await page.evaluate(async () => {
      await new Promise((resolve) => {
          const distance = 400
          const delay = 80
          const timer = setInterval(() => {
            window.scrollBy(0, distance)
            if (window.scrollY + window.innerHeight >= document.body.scrollHeight) {
              clearInterval(timer)
              window.scrollTo(0, 0)
              resolve()
            }
          }, delay)
          setTimeout(() => {
            clearInterval(timer)
            window.scrollTo(0, 0)
            resolve()
          }, 8000)
        })
    }).catch(() => undefined);
    await new Promise((resolve) => setTimeout(resolve, 800));
    assertNoBrowserFailures("scroll");


    assertNoBrowserFailures("html");

    let screenshotUrl = ""
    let screenshotAboveFold

    if (!input.noScreenshots) {
      phase = "screenshot";
      assertNoBrowserFailures("screenshot");
      const fullScreenshot = Buffer.from(await page.screenshot({ fullPage: true, type: "png" }));
      assertNoBrowserFailures("screenshot");
      screenshotUrl = "data:image/png;base64," + fullScreenshot.toString("base64");
      const foldScreenshot = Buffer.from(await page.screenshot({ type: "png" }));
      assertNoBrowserFailures("screenshot");
      screenshotAboveFold = "data:image/png;base64," + foldScreenshot.toString("base64");
    }

    phase = "evaluate";
    assertNoBrowserFailures("evaluate");
    const browserExtract = Function("return (" + input.browserExtractSource + ")")();
    const result = await page.evaluate(browserExtract, {
      scopeSelector: input.scopeSelector,
      maxDepth: input.maxDepth,
      maxChildren: input.maxChildren,
      maxTextLen: input.maxTextLen,
      styleProps: input.styleProps,
      skipTags: input.skipTags,
      captureHtml: input.captureHtml,
    });
    assertNoBrowserFailures("artifact");

    return { ok: true, title, screenshotUrl, screenshotAboveFold, html: result.html, result };
  } catch (error) {
    if (error instanceof BrowserNodeSidecarError && error.kind === "aborted") throw error
    signal?.throwIfAborted()
    return {
      ok: false,
      phase,
      message: error && error.message ? error.message : String(error),
      stack: error && error.stack ? error.stack : undefined,
    };
  } finally {
    if (browser) {
      await browser.close().catch(() => undefined);
    }
  }
}

main()
  .then((result) => process.stdout.write(JSON.stringify(result)))
  .catch((error) => {
    process.stdout.write(JSON.stringify({
      ok: false,
      phase: "launch",
      message: error && error.message ? error.message : String(error),
      stack: error && error.stack ? error.stack : undefined,
    }));
  });
`

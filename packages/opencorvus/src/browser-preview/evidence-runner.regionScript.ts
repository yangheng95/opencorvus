import { BROWSER_PREVIEW_SIDECAR_PRELUDE } from "./sidecar-helpers"

const BROWSER_PREVIEW_REGION_COMPARISON_SCRIPT =
  String.raw`
const fs = require("node:fs/promises");
const path = require("node:path");
const playwrightRequirePath = process.argv[3];
if (!playwrightRequirePath) throw new Error("Browser Node sidecar argv[3] Playwright module path is required.");
const { chromium } = require(playwrightRequirePath);
` +
  BROWSER_PREVIEW_SIDECAR_PRELUDE +
  String.raw`
function routeUrl(base, route) {
  return new URL(route, base).toString();
}

async function collectDom(page) {
  return page.evaluate(() => {
    const body = document.body;
    const text = body ? (body.innerText || "").trim() : "";
    return {
      text_length: text.length,
      node_count: document.querySelectorAll("*").length,
      body_descendant_count: body ? body.getElementsByTagName("*").length : 0,
    };
  });
}

function createRouteDiagnosticsRecorder(page) {
  let failedRequests = [];
  let consoleErrors = [];
  let pageErrors = [];
  page.on("response", (res) => {
    const status = res.status();
    if (browserFailure("response", res.url(), status)) {
      failedRequests.push({ url: res.url(), status, reason: res.statusText() || "HTTP " + status });
    }
  });
  page.on("requestfailed", (req) => {
    if (!browserFailure("requestfailed", req.url())) return;
    failedRequests.push({ url: req.url(), status: 0, reason: req.failure()?.errorText || "request failed" });
  });
  page.on("console", (msg) => {
    const text = msg.text();
    if (msg.type() === "error" && !isResourceLoadConsoleError(text)) consoleErrors.push(text.slice(0, 400));
  });
  page.on("pageerror", (err) => pageErrors.push((err?.message || String(err)).slice(0, 400)));
  return {
    reset() {
      failedRequests = [];
      consoleErrors = [];
      pageErrors = [];
    },
    snapshot() {
      return {
        failed_requests: failedRequests.slice(),
        console_errors: consoleErrors.slice(),
        page_errors: pageErrors.slice(),
      };
    },
  };
}

async function navigate(page, recorder, input, route) {
  recorder.reset();
  let response = null;
  let navigationError = "";
  const targetUrl = routeUrl(input.url, route);
  try {
    response = await withBrowserInactivity(
      page,
      "navigate " + targetUrl,
      input.navigationTimeoutMs,
      () => page.goto(targetUrl, { waitUntil: "load", timeout: 0 }),
      { failOnBrowserFailure: false },
    );
  } catch (error) {
    navigationError = error?.message || String(error);
  }
  await new Promise((resolve) => setTimeout(resolve, input.settleMs));
  const status = response ? response.status() : 0;
  const headers = response ? response.headers() : {};
  const contentType = String(headers["content-type"] || "").toLowerCase();
  const bodyLength = response ? (await response.body()).length : 0;
  return { route, targetUrl, status, contentType, bodyLength, navigationError, finalUrl: page.url() };
}

async function diagnoseCapture(page, recorder, navigation, screenshotPath) {
  const { route, targetUrl, status, contentType, bodyLength, navigationError } = navigation;
  const dom = await collectDom(page);
  const title = await page.title();
  const image = await page.screenshot({ path: screenshotPath, type: "png", fullPage: true });
  // A full-page layout can change between DOM inspection and rasterization.
  const pageSize = { width: image.readUInt32BE(16), height: image.readUInt32BE(20) };
  const recorded = recorder.snapshot();
  const validAppPage =
    !navigationError &&
    status >= 200 &&
    status < 300 &&
    contentType.includes("text/html") &&
    bodyLength >= 200 &&
    dom.body_descendant_count > 0 &&
    recorded.failed_requests.length === 0 &&
    recorded.console_errors.length === 0 &&
    recorded.page_errors.length === 0;
  const reasons = [];
  if (navigationError) reasons.push("navigation=" + navigationError);
  if (status < 200 || status >= 300) reasons.push("status=" + status);
  if (!contentType.includes("text/html")) reasons.push("content-type=" + (contentType || "(missing)"));
  if (bodyLength < 200) reasons.push("body=" + bodyLength + "B");
  if (dom.body_descendant_count <= 0) reasons.push("dom_descendants=" + dom.body_descendant_count);
  if (recorded.failed_requests.length > 0) reasons.push("failed_requests=" + recorded.failed_requests.length);
  if (recorded.console_errors.length > 0) reasons.push("console_errors=" + recorded.console_errors.length);
  if (recorded.page_errors.length > 0) reasons.push("page_errors=" + recorded.page_errors.length);
  return {
    route,
    url: targetUrl,
    final_url: page.url(),
    status,
    content_type: contentType,
    body_length: bodyLength,
    title,
    dom,
    page_size: pageSize,
    navigation_error: navigationError,
    ...recorded,
    valid_app_page: validAppPage,
    reason: validAppPage ? undefined : reasons.join(", "),
    screenshot_path: screenshotPath,
  };
}

async function locate(page, locator) {
  const target = locatorFor(page, locator).first();
  const visible = await target.isVisible();
  if (!visible) return null;
  const box = await target.boundingBox();
  if (!box || box.width <= 0 || box.height <= 0) return null;
  const left = Math.max(0, box.x);
  const top = Math.max(0, box.y);
  const width = box.x + box.width - left;
  const height = box.y + box.height - top;
  return width > 0 && height > 0 ? { x: left, y: top, width, height } : null;
}

function locatorFor(page, locator) {
  if (locator.kind === "role") return page.getByRole(locator.role, { name: locator.name });
  return page.locator(selectorFor(locator));
}

function selectorFor(locator) {
  if (locator.kind === "selector") return locator.value;
  if (locator.kind === "test-id") return "[data-testid=" + JSON.stringify(locator.value) + "]";
  if (locator.kind === "data-oc-region") return "[data-oc-region=" + JSON.stringify(locator.value) + "]";
  throw new Error("Unsupported locator kind: " + locator.kind);
}

async function main() {
  const input = JSON.parse(Buffer.from(process.argv[2], "base64").toString("utf8"));
  let browser;
  try {
    browser = await chromium.launch(input.launchOptions);
    const regions = [];
    for (const viewportID of input.viewportIDs) {
      const firstBinding = input.bindings.find((binding) => binding.viewportID === viewportID);
      if (!firstBinding) throw new Error("Region comparison viewport has no binding: " + viewportID);
      const viewport = firstBinding.viewport;
      const context = await browser.newContext({ viewport, deviceScaleFactor: 1 });
      try {
        await installBrowserPreviewNetworkGuard(context, input.selfOrigin);
        const page = await context.newPage();
        const recorder = createRouteDiagnosticsRecorder(page);
        let navigation;
        page.on("framenavigated", frame => { if (frame === page.mainFrame()) navigation = undefined; });
        const viewportDir = path.join(input.outDir, "implementation", viewportID);
        await fs.mkdir(viewportDir, { recursive: true });
        for (const binding of input.bindings.filter((item) => item.viewportID === viewportID)) {
          if (!navigation || navigation.route !== binding.route || navigation.finalUrl !== page.url()) {
            navigation = await navigate(page, recorder, input, binding.route);
          }
          const regionScreenshotPath = binding.screenshotPath;
          const routeDiagnostics = await diagnoseCapture(page, recorder, navigation, regionScreenshotPath);
          if (!routeDiagnostics.valid_app_page) {
            const reason = "Implementation route did not render a valid app page: route=" + binding.route + " url=" + routeDiagnostics.url + " " + routeDiagnostics.reason;
            regions.push({
              regionID: binding.regionID,
              stateID: binding.stateID,
              viewportID,
              status: "failed",
              reason,
              screenshotPath: regionScreenshotPath,
              viewport,
              fullpageSize: routeDiagnostics.page_size,
              routeDiagnostics,
            });
            continue;
          }
          const bbox = await locate(page, binding.locator);
          if (!bbox) {
            regions.push({
              regionID: binding.regionID,
              stateID: binding.stateID,
              viewportID,
              status: "failed",
              reason: "Implementation locator did not match any visible element.",
              screenshotPath: regionScreenshotPath,
              viewport,
              fullpageSize: routeDiagnostics.page_size,
              routeDiagnostics,
            });
            continue;
          }
          regions.push({
            regionID: binding.regionID,
            stateID: binding.stateID,
            viewportID,
            status: "completed",
            bbox,
            screenshotPath: regionScreenshotPath,
            viewport,
            fullpageSize: routeDiagnostics.page_size,
            routeDiagnostics,
          });
        }
      } finally {
        await context.close();
      }
    }
    process.stdout.write(JSON.stringify({ ok: true, regions }));
  } catch (error) {
    process.stdout.write(JSON.stringify({ ok: false, message: error?.message || String(error), stack: error?.stack }));
    process.exitCode = 1;
  } finally {
    if (browser) await browser.close();
  }
}

main();
`

export { BROWSER_PREVIEW_REGION_COMPARISON_SCRIPT }

import { BROWSER_PREVIEW_SIDECAR_PRELUDE } from "./sidecar-helpers"

export const LAYOUT_GEOMETRY_NAVIGATION = String.raw`
${BROWSER_PREVIEW_SIDECAR_PRELUDE}

async function navigateLayoutGeometry(page, url, timeoutMs) {
  const response = await withBrowserInactivity(
    page,
    "layout geometry navigate",
    timeoutMs,
    () => page.goto(url, { waitUntil: "load", timeout: 0 }),
    { failureStage: "layout geometry capture" },
  );
  const status = response?.status() ?? 0;
  if (status < 200 || status >= 300) {
    throw new Error("Layout geometry route returned HTTP " + status + ": " + url);
  }
  return response;
}
`

export const BROWSER_PREVIEW_LAYOUT_GEOMETRY_SCRIPT = String.raw`
${LAYOUT_GEOMETRY_NAVIGATION}

const playwrightRequirePath = process.argv[3];
if (!playwrightRequirePath) throw new Error("Browser Node sidecar argv[3] Playwright module path is required.");
const { chromium } = require(playwrightRequirePath);

function decodePayload() {
  return JSON.parse(Buffer.from(process.argv[2], "base64").toString("utf8"));
}

function routeUrl(baseUrl, route) {
  const base = new URL(baseUrl);
  return new URL(route, base).toString();
}

function locatorSelector(locator) {
  if (locator.kind === "selector") return locator.value;
  if (locator.kind === "test-id") return "[data-testid=" + JSON.stringify(locator.value) + "]";
  if (locator.kind === "data-oc-region") return "[data-oc-region=" + JSON.stringify(locator.value) + "]";
  throw new Error("Role locators do not have a selector string.");
}

function findLocator(page, locator) {
  if (locator.kind === "role") return page.getByRole(locator.role, { name: locator.name }).first();
  return page.locator(locatorSelector(locator)).first();
}

function round(value) {
  return Number(Number(value).toFixed(3));
}

function px(value) {
  const parsed = Number.parseFloat(String(value || "0"));
  return Number.isFinite(parsed) ? round(parsed) : 0;
}

async function collectPage(page) {
  return page.evaluate(() => {
    const root = document.documentElement;
    const body = document.body;
    const bodyStyle = body ? getComputedStyle(body) : undefined;
    const box = (el) => ({
      clientWidth: el ? el.clientWidth : 0,
      scrollWidth: el ? el.scrollWidth : 0,
      offsetWidth: el ? el.offsetWidth : 0,
      clientHeight: el ? el.clientHeight : 0,
      scrollHeight: el ? el.scrollHeight : 0,
      offsetHeight: el ? el.offsetHeight : 0,
    });
    const rootBox = box(root);
    const bodyBox = box(body);
    const scrollWidth = Math.max(rootBox.scrollWidth, bodyBox.scrollWidth);
    const scrollHeight = Math.max(rootBox.scrollHeight, bodyBox.scrollHeight);
    return {
      url: window.location.href,
      title: document.title || "",
      viewport: { width: window.innerWidth, height: window.innerHeight },
      scroll: { x: Math.round(window.scrollX), y: Math.round(window.scrollY) },
      root: rootBox,
      body: {
        ...bodyBox,
        margin: {
          top: Number.parseFloat(bodyStyle?.marginTop || "0") || 0,
          right: Number.parseFloat(bodyStyle?.marginRight || "0") || 0,
          bottom: Number.parseFloat(bodyStyle?.marginBottom || "0") || 0,
          left: Number.parseFloat(bodyStyle?.marginLeft || "0") || 0,
        },
      },
      overflow: {
        horizontal: scrollWidth > window.innerWidth + 1,
        vertical: scrollHeight > window.innerHeight + 1,
        overflowX: Math.max(0, scrollWidth - window.innerWidth),
        overflowY: Math.max(0, scrollHeight - window.innerHeight),
      },
    };
  });
}

async function collectRegion(page, region) {
  const locator = findLocator(page, region.locator);
  const visible = await locator.isVisible();
  if (!visible) {
    return {
      regionID: region.regionID,
      status: "failed",
      reason: "locator did not match a visible element",
      locator: region.locator,
      sourceBBox: region.sourceBBox,
      sourceRefs: region.sourceRefs,
    };
  }
  await locator.scrollIntoViewIfNeeded({ timeout: 5000 });
  const box = await locator.boundingBox();
  if (!box || box.width <= 0 || box.height <= 0) {
    return {
      regionID: region.regionID,
      status: "failed",
      reason: "locator matched a zero-size element",
      locator: region.locator,
      sourceBBox: region.sourceBBox,
      sourceRefs: region.sourceRefs,
    };
  }
  return locator.evaluate((node, input) => {
    const rect = node.getBoundingClientRect();
    const style = getComputedStyle(node);
    const root = document.documentElement;
    const body = document.body;
    const pageWidth = Math.max(root.scrollWidth, body ? body.scrollWidth : 0, window.innerWidth);
    const pageHeight = Math.max(root.scrollHeight, body ? body.scrollHeight : 0, window.innerHeight);
    const round = (value) => Number(Number(value).toFixed(3));
    const px = (value) => {
      const parsed = Number.parseFloat(String(value || "0"));
      return Number.isFinite(parsed) ? round(parsed) : 0;
    };
    const borderBox = {
      x: round(rect.x + window.scrollX),
      y: round(rect.y + window.scrollY),
      width: round(rect.width),
      height: round(rect.height),
    };
    const viewportBox = {
      x: round(rect.x),
      y: round(rect.y),
      width: round(rect.width),
      height: round(rect.height),
    };
    return {
      regionID: input.regionID,
      status: "captured",
      locator: input.locator,
      sourceBBox: input.sourceBBox,
      sourceRefs: input.sourceRefs,
      borderBox,
      viewportBox,
      margin: {
        top: px(style.marginTop),
        right: px(style.marginRight),
        bottom: px(style.marginBottom),
        left: px(style.marginLeft),
      },
      padding: {
        top: px(style.paddingTop),
        right: px(style.paddingRight),
        bottom: px(style.paddingBottom),
        left: px(style.paddingLeft),
      },
      gap: {
        row: style.rowGap,
        column: style.columnGap,
      },
      edgeOffsets: {
        viewportLeft: round(rect.left),
        viewportRight: round(window.innerWidth - rect.right),
        viewportTop: round(rect.top),
        viewportBottom: round(window.innerHeight - rect.bottom),
        pageLeft: borderBox.x,
        pageRight: round(pageWidth - (borderBox.x + borderBox.width)),
        pageTop: borderBox.y,
        pageBottom: round(pageHeight - (borderBox.y + borderBox.height)),
      },
      computed: {
        display: style.display,
        position: style.position,
        boxSizing: style.boxSizing,
        width: style.width,
        minWidth: style.minWidth,
        maxWidth: style.maxWidth,
        height: style.height,
        minHeight: style.minHeight,
        maxHeight: style.maxHeight,
        overflowX: style.overflowX,
        overflowY: style.overflowY,
        transform: style.transform,
      },
    };
  }, region);
}

async function captureSample(browser, payload, sample) {
  const context = await browser.newContext({ viewport: { width: sample.width, height: sample.height } });
  const page = await context.newPage();
  try {
    await navigateLayoutGeometry(page, routeUrl(payload.url, payload.route), payload.navigationTimeoutMs);
    if (payload.settleMs > 0) await page.waitForTimeout(payload.settleMs);
    const pageGeometry = await collectPage(page);
    const regions = [];
    for (const region of payload.regions) {
      regions.push(await collectRegion(page, region));
    }
    return {
      sampleID: sample.id,
      primary: sample.primary,
      viewport: { width: sample.width, height: sample.height },
      page: pageGeometry,
      regions,
    };
  } finally {
    await context.close();
  }
}

(async () => {
  let browser;
  try {
    const payload = decodePayload();
    browser = await chromium.launch(payload.launchOptions);
    const samples = [];
    for (const sample of payload.samples) {
      samples.push(await captureSample(browser, payload, sample));
    }
    process.stdout.write(JSON.stringify({ ok: true, samples, diagnostics: [] }));
  } catch (error) {
    process.stdout.write(JSON.stringify({
      ok: false,
      message: error instanceof Error ? error.message : String(error),
      stack: error instanceof Error ? error.stack : undefined,
    }));
  } finally {
    if (browser) await browser.close();
  }
})();
`

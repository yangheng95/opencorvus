import { BROWSER_PREVIEW_SIDECAR_PRELUDE } from "./sidecar-helpers"

const BROWSER_PREVIEW_BATCH_SCRIPT =
  String.raw`
const playwrightRequirePath = process.argv[3];
if (!playwrightRequirePath) throw new Error("Browser Node sidecar argv[3] Playwright module path is required.");
const { chromium } = require(playwrightRequirePath);
` +
  BROWSER_PREVIEW_SIDECAR_PRELUDE +
  String.raw`
async function collectDom(page) {
  return page.evaluate(() => {
    const body = document.body;
    const text = body ? (body.innerText || "").trim() : "";
    const nodeCount = document.querySelectorAll("*").length;
    const bodyDescendantCount = body ? body.getElementsByTagName("*").length : 0;
    const hasBodyChildren = !!body && body.children.length > 0;
    const isEmptyRootShell = (() => {
      if (!body) return true;
      const elementChildren = Array.from(body.children).filter(
        (c) => c.tagName !== "SCRIPT" && c.tagName !== "STYLE" && c.tagName !== "NOSCRIPT",
      );
      if (elementChildren.length !== 1) return false;
      const sole = elementChildren[0];
      if (sole.id !== "root" && sole.id !== "app" && sole.id !== "__next") return false;
      return sole.querySelectorAll("*").length <= 1;
    })();
    return { textLength: text.length, nodeCount, bodyDescendantCount, hasBodyChildren, isEmptyRootShell };
  });
}

async function collectGlyphCoverage(page) {
  return page.evaluate(() => {
    // CJK means Chinese, Japanese, and Korean unified ideograph coverage.
    const cjkTextPattern = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/u;
    const samples = [];
    const failed = [];
    const walker = document.createTreeWalker(document.body || document.documentElement, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode()) && samples.length < 24) {
      const text = String(node.textContent || "").replace(/\s+/g, " ").trim();
      if (!cjkTextPattern.test(text)) continue;
      const parent = node.parentElement;
      if (!parent || !isVisible(parent)) continue;
      const style = getComputedStyle(parent);
      const sampleText = Array.from(text).filter((char) => cjkTextPattern.test(char)).slice(0, 8).join("");
      if (!sampleText) continue;
      const fontSpec = [style.fontStyle, style.fontVariant, style.fontWeight, style.fontSize, style.fontFamily]
        .filter(Boolean)
        .join(" ");
      samples.push({
        text: sampleText,
        font_family: style.fontFamily,
        font_spec: fontSpec,
        font_size: style.fontSize,
      });
    }

    for (const sample of samples) {
      const fontReady = typeof document.fonts?.check === "function" ? document.fonts.check(sample.font_spec, sample.text) : false;
      const missingChars = Array.from(new Set(Array.from(sample.text))).filter((char) =>
        glyphMatchesMissingGlyph(char, sample.font_spec, sample.font_size),
      );
      if (!fontReady || missingChars.length > 0) {
        failed.push({
          text: sample.text,
          font_family: sample.font_family,
          font_spec: sample.font_spec,
          reason: !fontReady ? "document.fonts.check failed" : "canvas glyph matched missing-glyph sentinel",
          missing_chars: missingChars,
        });
      }
    }

    return { passed: failed.length === 0, checked: samples.length, failed };

    function isVisible(element) {
      const style = getComputedStyle(element);
      if (style.display === "none" || style.visibility === "hidden" || Number(style.opacity) === 0) return false;
      const rect = element.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    }

    function glyphMatchesMissingGlyph(char, fontSpec, fontSize) {
      const actual = glyphFingerprint(char, fontSpec, fontSize);
      const missing = glyphFingerprint(String.fromCodePoint(0x10ffff), fontSpec, fontSize);
      return (
        actual.ink > 0 &&
        missing.ink > 0 &&
        actual.hash === missing.hash &&
        actual.minX === missing.minX &&
        actual.minY === missing.minY &&
        actual.maxX === missing.maxX &&
        actual.maxY === missing.maxY
      );
    }

    function glyphFingerprint(char, fontSpec, fontSize) {
      const size = Number.parseFloat(fontSize) || 16;
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(48, Math.min(192, Math.ceil(size * 5)));
      canvas.height = Math.max(48, Math.min(192, Math.ceil(size * 5)));
      const ctx = canvas.getContext("2d");
      if (!ctx) return { ink: 0, hash: "0", minX: 0, minY: 0, maxX: 0, maxY: 0 };
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.fillStyle = "#000";
      ctx.font = fontSpec;
      ctx.textBaseline = "top";
      ctx.fillText(char, 4, 4);
      const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
      let ink = 0;
      let minX = canvas.width;
      let minY = canvas.height;
      let maxX = 0;
      let maxY = 0;
      let hash = 2166136261;
      for (let y = 0; y < canvas.height; y += 1) {
        for (let x = 0; x < canvas.width; x += 1) {
          const i = (y * canvas.width + x) * 4;
          const alpha = data[i + 3];
          if (alpha <= 8) continue;
          ink += 1;
          minX = Math.min(minX, x);
          minY = Math.min(minY, y);
          maxX = Math.max(maxX, x);
          maxY = Math.max(maxY, y);
          hash ^= data[i] + (data[i + 1] << 8) + (data[i + 2] << 16) + (alpha << 24);
          hash = Math.imul(hash, 16777619) >>> 0;
        }
      }
      return {
        ink,
        hash: hash.toString(16),
        minX: ink ? minX : 0,
        minY: ink ? minY : 0,
        maxX: ink ? maxX : 0,
        maxY: ink ? maxY : 0,
      };
    }
  });
}

async function captureViewport(browser, input, viewport) {
  const context = await browser.newContext({
    viewport: { width: viewport.width, height: viewport.height },
    deviceScaleFactor: 1,
  });
  let observed;
  try {
    await installBrowserPreviewNetworkGuard(context, input.selfOrigin);
    const page = await context.newPage();
    const actual = page.viewportSize();
    observed = { ...actual, capped: actual.width !== viewport.width || actual.height !== viewport.height };
    const failedRequests = [];
    let totalResponses = 0;
    page.on("response", (res) => {
      totalResponses += 1;
      const status = res.status();
      if (browserFailure("response", res.url(), status)) {
        failedRequests.push({ url: res.url(), status, reason: res.statusText() || "HTTP " + status });
      }
    });
    page.on("requestfailed", (req) => {
      if (!browserFailure("requestfailed", req.url())) return;
      failedRequests.push({ url: req.url(), status: 0, reason: req.failure()?.errorText || "request failed" });
    });
    const consoleErrors = [];
    page.on("console", (msg) => {
      if (msg.type() !== "error") return;
      const text = msg.text().slice(0, 400);
      if (isResourceLoadConsoleError(text)) return;
      consoleErrors.push(text);
    });
    const pageErrors = [];
    page.on("pageerror", (err) => pageErrors.push((err?.message || String(err)).slice(0, 400)));
    await page.exposeFunction("__opencorvusCaptureUnhandledRejection", (message) => {
      pageErrors.push(("unhandledrejection: " + message).slice(0, 400));
    });
    await page.addInitScript(() => {
      window.addEventListener("unhandledrejection", (event) => {
        const reason = event.reason;
        const message =
          reason instanceof Error ? reason.message : typeof reason === "string" ? reason : JSON.stringify(reason);
        window.__opencorvusCaptureUnhandledRejection?.(message);
      });
    });
    const response = await withBrowserInactivity(
      page,
      "navigate " + input.url,
      input.navigationTimeoutMs,
      () => page.goto(input.url, { waitUntil: "load", timeout: 0 }),
    );
    const status = response?.status() || 0;
    const contentType = String(response?.headers()["content-type"] || "").toLowerCase();
    const bodyBuf = response ? await response.body() : Buffer.alloc(0);
    let httpReason = "";
    if (status < 200 || status >= 300) httpReason = "status=" + status;
    else if (!contentType.includes("text/html")) httpReason = "content-type=" + (contentType || "(missing)") + " - app root must serve text/html";
    else if (bodyBuf.length < 200) httpReason = "body=" + bodyBuf.length + "B - too small to be an app shell";
    await new Promise((resolve) => setTimeout(resolve, input.settleMs));
    const dom = await collectDom(page);
    const pageSize = await collectPageSize(page);
    const glyph = await collectGlyphCoverage(page);
    await page.screenshot({
      path: viewport.screenshotPath,
      type: "png",
      fullPage: true,
    });
    const passed =
      status >= 200 &&
      status < 300 &&
      contentType.includes("text/html") &&
      bodyBuf.length >= 200 &&
      failedRequests.length === 0 &&
      consoleErrors.length === 0 &&
      pageErrors.length === 0 &&
      dom.bodyDescendantCount >= input.minDomDescendants &&
      glyph.passed;
    const failedLayers = [];
    if (status < 200 || status >= 300 || !contentType.includes("text/html") || bodyBuf.length < 200) failedLayers.push("http");
    if (failedRequests.length > 0) failedLayers.push("asset");
    if (consoleErrors.length > 0 || pageErrors.length > 0) failedLayers.push("js");
    if (dom.bodyDescendantCount < input.minDomDescendants) failedLayers.push("dom");
    if (!glyph.passed) failedLayers.push("glyph");
    return {
      id: viewport.id,
      captured: true,
      passed,
      target_url: input.url,
      path: viewport.screenshotPath,
      size: pageSize,
      requested_viewport: { width: viewport.width, height: viewport.height },
      viewport: observed,
      layers: {
        http: { passed: !failedLayers.includes("http"), status, content_type: contentType, body_length: bodyBuf.length, reason: httpReason },
        asset: { passed: failedRequests.length === 0, total: totalResponses, failed: failedRequests },
        dom: { passed: dom.bodyDescendantCount >= input.minDomDescendants, body_descendants: dom.bodyDescendantCount, required: input.minDomDescendants },
        js: { passed: consoleErrors.length === 0 && pageErrors.length === 0, console_errors: consoleErrors, page_errors: pageErrors },
        glyph,
        pixel: { passed: false, variance: 0, floor: 25, screenshot_path: viewport.screenshotPath },
        expected: { passed: true, missing_selectors: [], missing_texts: [] },
      },
      dom,
      summary: passed ? "browser preview capture passed on " + input.url : "failed layers: " + failedLayers.join(", "),
    };
  } catch (error) {
    if (!observed) throw error;
    const message = error?.message || String(error);
    return {
      id: viewport.id,
      captured: false,
      passed: false,
      requested_viewport: { width: viewport.width, height: viewport.height },
      viewport: observed,
      capture_error: { kind: "capture_failed", message },
      summary: "browser preview capture failed: " + message,
    };
  } finally {
    await context.close();
  }
}

async function main() {
  const input = JSON.parse(Buffer.from(process.argv[2], "base64").toString("utf8"));
  let browser;
  try {
    browser = await chromium.launch(input.launchOptions);
    const captures = [];
    for (const viewport of input.viewports) {
      captures.push(await captureViewport(browser, input, viewport));
    }
    process.stdout.write(JSON.stringify({ ok: true, captures }));
  } catch (error) {
    process.stdout.write(JSON.stringify({
      ok: false,
      message: error?.message || String(error),
      stack: error?.stack,
    }));
    process.exitCode = 1;
  } finally {
    if (browser) await browser.close();
  }
}

main();
`

export { BROWSER_PREVIEW_BATCH_SCRIPT }

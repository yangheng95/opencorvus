import { describe, expect, test } from "bun:test"
import {
  evaluateFrameEmbedPolicy,
  extractHtmlMetadata,
  probeWebEmbedUrl,
  WebEmbedProbeInvalidUrlError,
} from "../../src/server/web-embed-probe"

describe("web embed probe", () => {
  test("extracts normalized HTML title and description metadata", () => {
    const html = `
      <!doctype html>
      <html>
        <head>
          <title>  OpenCorvus &amp; Docs &#8212; Guide  </title>
          <meta name="description" content="Unified   Right Dock &quot;preview&quot; guide">
        </head>
        <body>Hello</body>
      </html>
    `
    expect(extractHtmlMetadata(html)).toEqual({
      title: "OpenCorvus & Docs — Guide",
      description: 'Unified Right Dock "preview" guide',
    })
  })

  test("evaluates X-Frame-Options DENY and SAMEORIGIN against viewerOrigin", () => {
    expect(
      evaluateFrameEmbedPolicy({
        headers: new Headers({ "x-frame-options": "DENY" }),
        finalUrl: "https://github.com/opencorvus",
        viewerOrigin: "http://127.0.0.1:7878",
      }),
    ).toEqual({
      embeddable: false,
      blockReason: "x-frame-options",
      detail: "X-Frame-Options: DENY",
    })

    expect(
      evaluateFrameEmbedPolicy({
        headers: new Headers({ "x-frame-options": "SAMEORIGIN" }),
        finalUrl: "http://127.0.0.1:7878/docs",
        viewerOrigin: "http://127.0.0.1:7878",
      }),
    ).toEqual({ embeddable: true })

    expect(
      evaluateFrameEmbedPolicy({
        headers: new Headers({ "x-frame-options": "SAMEORIGIN" }),
        finalUrl: "http://127.0.0.1:5173/app",
        viewerOrigin: "http://127.0.0.1:7878",
      }),
    ).toEqual({
      embeddable: false,
      blockReason: "x-frame-options",
      detail: "X-Frame-Options: SAMEORIGIN",
    })
  })

  test("prefers CSP frame-ancestors over X-Frame-Options and matches host patterns", () => {
    expect(
      evaluateFrameEmbedPolicy({
        headers: new Headers({
          "x-frame-options": "DENY",
          "content-security-policy": "default-src 'self'; frame-ancestors http://127.0.0.1:* https://*.example.com",
        }),
        finalUrl: "https://app.example.com/report",
        viewerOrigin: "http://127.0.0.1:7878",
      }),
    ).toEqual({ embeddable: true })

    expect(
      evaluateFrameEmbedPolicy({
        headers: new Headers({
          "content-security-policy": "frame-ancestors 'none'",
        }),
        finalUrl: "https://restricted.example.com",
        viewerOrigin: "http://127.0.0.1:7878",
      }),
    ).toEqual({
      embeddable: false,
      blockReason: "csp-frame-ancestors",
      detail: "Content-Security-Policy: frame-ancestors 'none'",
    })
  })

  test("probes live HTTP responses and reports metadata and reachability cleanly", async () => {
    const server = Bun.serve({
      port: 0,
      fetch(req) {
        const pathname = new URL(req.url).pathname
        if (pathname === "/open") {
          return new Response(
            "<html><head><title>Local Dev App</title><meta property='og:description' content='Live local preview'></head><body>ok</body></html>",
            { headers: { "content-type": "text/html; charset=utf-8" } },
          )
        }
        return new Response(
          "<html><head><title>Locked Portal</title></head><body>locked</body></html>",
          {
            headers: {
              "content-type": "text/html; charset=utf-8",
              "x-frame-options": "DENY",
            },
          },
        )
      },
    })
    try {
      const openResult = await probeWebEmbedUrl({
        url: `http://127.0.0.1:${server.port}/open`,
        viewerOrigin: "http://127.0.0.1:7878",
      })
      expect(openResult).toEqual({
        url: `http://127.0.0.1:${server.port}/open`,
        finalUrl: `http://127.0.0.1:${server.port}/open`,
        status: 200,
        contentType: "text/html; charset=utf-8",
        title: "Local Dev App",
        description: "Live local preview",
        embeddable: true,
      })

      const lockedResult = await probeWebEmbedUrl({
        url: `http://127.0.0.1:${server.port}/locked`,
        viewerOrigin: "http://127.0.0.1:7878",
      })
      expect(lockedResult).toEqual({
        url: `http://127.0.0.1:${server.port}/locked`,
        finalUrl: `http://127.0.0.1:${server.port}/locked`,
        status: 200,
        contentType: "text/html; charset=utf-8",
        title: "Locked Portal",
        embeddable: false,
        blockReason: "x-frame-options",
        detail: "X-Frame-Options: DENY",
      })
    } finally {
      server.stop(true)
    }
  })

  test("rejects non-HTTP schemes with WebEmbedProbeInvalidUrlError", async () => {
    await expect(probeWebEmbedUrl({ url: "file:///etc/passwd" })).rejects.toBeInstanceOf(WebEmbedProbeInvalidUrlError)
    await expect(probeWebEmbedUrl({ url: "javascript:alert(1)" })).rejects.toBeInstanceOf(WebEmbedProbeInvalidUrlError)
  })
})

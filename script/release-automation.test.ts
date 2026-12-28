import { describe, expect, test } from "bun:test"
import {
  RELEASE_BUDGET_MS, RELEASE_RESULT_JOB, WEBSITE_RESULT_JOB,
  assertReleaseBudget, cancelReleaseWebsite, dispatchReleaseWebsite,
  githubActionsClient, readReleaseRun, releaseDeadline, waitForReleaseWebsite,
  watchReleaseDeadline, type ActionsRun,
} from "./release-automation"

const started = Date.parse("2026-09-21T10:00:00Z")
const source = "a".repeat(40)
const parent: ActionsRun = {
  id: 41, created_at: new Date(started).toISOString(), head_sha: source,
  path: ".github/workflows/build.yml", status: "in_progress", conclusion: null,
  html_url: "https://github.com/owner/repo/actions/runs/41",
}
const website: ActionsRun = {
  ...parent, id: 72, path: ".github/workflows/deploy-opencorvus-com.yml",
  html_url: "https://github.com/owner/repo/actions/runs/72",
}

async function withAPI(
  handle: (request: Request, route: string) => Response | Promise<Response>,
  run: (client: ReturnType<typeof githubActionsClient>) => Promise<void>,
) {
  const server = Bun.serve({
    port: 0,
    fetch(request) {
      const url = new URL(request.url)
      return handle(request, url.pathname.replace("/repos/owner/repo/", "") + url.search)
    },
  })
  const transport = ((url, options) => {
    const target = new URL(String(url))
    return fetch(new URL(target.pathname + target.search, server.url), options)
  }) as typeof fetch
  try { await run(githubActionsClient("owner/repo", "fixture-token", transport)) }
  finally { server.stop(true) }
}

describe("automatic release lifecycle", () => {
  test("dispatches the exact website run after minute 30 and joins its successful completion", async () => {
    const requests: Array<{ method: string; route: string; body?: unknown }> = []
    let reads = 0
    let now = started + 30 * 60_000
    await withAPI(async (request, route) => {
      const body = request.method === "POST" ? await request.json() : undefined
      requests.push({ method: request.method, route, ...(body === undefined ? {} : { body }) })
      expect(request.headers.get("X-GitHub-Api-Version")).toBe("2026-03-10")
      if (route === "actions/runs/41") return Response.json(parent)
      if (route.endsWith("/dispatches")) return Response.json({ workflow_run_id: 72 })
      reads += 1
      return Response.json(reads === 1 ? website : { ...website, status: "completed", conclusion: "success" })
    }, async (client) => {
      const clock = { now: () => now, sleep: async (milliseconds: number) => { now += milliseconds } }
      const runID = await dispatchReleaseWebsite(client, { releaseRunID: 41, sourceSHA: source, version: "0.1.10" }, clock)
      expect(runID).toBe(72)
      const completed = await waitForReleaseWebsite(client, { releaseRunID: 41, websiteRunID: runID }, clock)
      expect({ id: completed.id, conclusion: completed.conclusion, elapsed: now - started }).toEqual({
        id: 72, conclusion: "success", elapsed: 30 * 60_000 + 10_000,
      })
    })
    expect(requests).toEqual([
      { method: "GET", route: "actions/runs/41" },
      { method: "POST", route: "actions/workflows/deploy-opencorvus-com.yml/dispatches", body: {
        ref: "main", inputs: { deployment_mode: "daily", release_version: "0.1.10", release_source_sha: source, release_run_id: "41" },
      } },
      { method: "GET", route: "actions/runs/41" },
      { method: "GET", route: "actions/runs/72" },
      { method: "GET", route: "actions/runs/72" },
    ])
  })

  test("a rerun retains the original creation deadline and expires with an explicit error", () => {
    const deadline = releaseDeadline({ ...parent, run_attempt: 3, run_started_at: new Date(started + 25 * 60_000).toISOString() } as ActionsRun)
    expect(deadline).toBe(started + 60 * 60_000)
    expect(assertReleaseBudget(deadline, started + 45 * 60_000)).toBe(15 * 60_000)
    expect(assertReleaseBudget(deadline, started + 59 * 60_000)).toBe(60_000)
    expect(() => assertReleaseBudget(deadline, started + 60 * 60_000)).toThrow("The original release's 60-minute budget has expired")
  })

  test("a failed website conclusion becomes the parent release error", async () => {
    await withAPI((_request, route) => Response.json(route === "actions/runs/41" ? parent : {
      ...website, status: "completed", conclusion: "failure",
    }), async (client) => {
      await expect(waitForReleaseWebsite(client, { releaseRunID: 41, websiteRunID: 72 }, {
        now: () => started + 60_000, sleep: async () => {},
      })).rejects.toMatchObject({ code: "WEBSITE_DEPLOYMENT_FAILED" })
    })
  })

  test("a temporary website read error still resolves the exact successful deployment", async () => {
    let now = started + 30 * 60_000
    let reads = 0
    await withAPI((_request, route) => {
      if (route === "actions/runs/41") return Response.json(parent)
      if (++reads === 1) return new Response(null, { status: 503 })
      return Response.json({ ...website, status: "completed", conclusion: "success" })
    }, async (client) => {
      const result = await waitForReleaseWebsite(client, { releaseRunID: 41, websiteRunID: 72 }, {
        now: () => now, sleep: async (milliseconds) => { now += milliseconds },
      })
      expect({ id: result.id, conclusion: result.conclusion, elapsed: now - started }).toEqual({
        id: 72, conclusion: "success", elapsed: 30 * 60_000 + 10_000,
      })
    })
  })

  test("dispatch reports budget exhaustion when the parent lookup consumes the last millisecond", async () => {
    let now = started + RELEASE_BUDGET_MS - 1
    await withAPI(() => {
      now += 1
      return Response.json(parent)
    }, async (client) => {
      await expect(dispatchReleaseWebsite(client, {
        releaseRunID: 41, sourceSHA: source, version: "0.1.10",
      }, { now: () => now })).rejects.toMatchObject({ code: "RELEASE_BUDGET_EXHAUSTED" })
    })
  })

  test("a missing dispatch receipt produces an explicit ambiguous-outcome error", async () => {
    await withAPI((_request, route) => Response.json(route === "actions/runs/41" ? parent : {}), async (client) => {
      await expect(dispatchReleaseWebsite(client, { releaseRunID: 41, sourceSHA: source, version: "0.1.10" }, { now: () => started }))
        .rejects.toMatchObject({ code: "WEBSITE_DISPATCH_ID_MISSING" })
    })
  })

  test("a dispatched website becomes readable at its exact ID and completes within the original budget", async () => {
    let now = started + 30 * 60_000
    const routes: string[] = []
    let reads = 0
    await withAPI((_request, route) => {
      routes.push(route)
      if (route === "actions/runs/41") return Response.json(parent)
      if (++reads === 1) return new Response(null, { status: 404 })
      return Response.json(reads === 2 ? website : { ...website, status: "completed", conclusion: "success" })
    }, async (client) => {
      const result = await waitForReleaseWebsite(client, { releaseRunID: 41, websiteRunID: 72 }, {
        now: () => now, sleep: async milliseconds => { now += milliseconds },
      })
      expect({ id: result.id, conclusion: result.conclusion, deadline: releaseDeadline(parent), now }).toEqual({
        id: 72, conclusion: "success", deadline: started + RELEASE_BUDGET_MS, now: started + 30 * 60_000 + 20_000,
      })
    })
    expect(routes).toEqual(["actions/runs/41", "actions/runs/72", "actions/runs/72", "actions/runs/72"])
  })

  test("website visibility waiting expires at the original parent deadline", async () => {
    let now = started + RELEASE_BUDGET_MS - 5_000
    await withAPI((_request, route) => route === "actions/runs/41"
      ? Response.json(parent) : new Response(null, { status: 404 }), async client => {
      await expect(waitForReleaseWebsite(client, { releaseRunID: 41, websiteRunID: 72 }, {
        now: () => now, sleep: async milliseconds => { now += milliseconds },
      })).rejects.toMatchObject({ code: "RELEASE_BUDGET_EXHAUSTED" })
      expect(now).toBe(started + RELEASE_BUDGET_MS)
    })
  })

  test("an observed website's later missing run returns the exact API error", async () => {
    let now = started + 30 * 60_000
    let reads = 0
    await withAPI((_request, route) => {
      if (route === "actions/runs/41") return Response.json(parent)
      return ++reads === 1 ? Response.json(website) : new Response(null, { status: 404 })
    }, async client => {
      await expect(waitForReleaseWebsite(client, { releaseRunID: 41, websiteRunID: 72 }, {
        now: () => now, sleep: async milliseconds => { now += milliseconds },
      })).rejects.toMatchObject({ code: "RELEASE_API_ERROR", status: 404 })
    })
  })

  test("the first visible run retains the exact website workflow identity contract", async () => {
    let now = started + 30 * 60_000
    let reads = 0
    await withAPI((_request, route) => {
      if (route === "actions/runs/41") return Response.json(parent)
      return ++reads === 1 ? new Response(null, { status: 404 }) : Response.json({ ...website, path: parent.path })
    }, async client => {
      await expect(waitForReleaseWebsite(client, { releaseRunID: 41, websiteRunID: 72 }, {
        now: () => now, sleep: async milliseconds => { now += milliseconds },
      })).rejects.toMatchObject({ code: "WEBSITE_RUN_MISMATCH" })
    })
  })

  test.each([200, 500])("the deadline owner cancels its exact run when an HTTP %i read crosses the limit", async (status) => {
    const requests: string[] = []
    let now = started + RELEASE_BUDGET_MS - 1
    await withAPI((request, route) => {
      requests.push(`${request.method} ${route}`)
      if (route === "actions/runs/41") return Response.json(parent)
      if (request.method === "POST") return new Response(null, { status: 202 })
      now += 2
      return Response.json({ jobs: [{ name: WEBSITE_RESULT_JOB, status: "completed", conclusion: "success" }] }, { status })
    }, async (client) => {
      await expect(watchReleaseDeadline(client, { releaseRunID: 41, currentRunID: 72, attempt: 2, resultJob: WEBSITE_RESULT_JOB }, {
        now: () => now, sleep: async (milliseconds) => { now += milliseconds },
      })).rejects.toMatchObject({ code: "RELEASE_BUDGET_EXHAUSTED" })
    })
    expect(requests).toEqual([
      "GET actions/runs/41", "GET actions/runs/41", "GET actions/runs/72/attempts/2/jobs?per_page=100&page=1", "POST actions/runs/72/cancel",
    ])
  })

  test("a delegated website observes cancellation of its exact parent", async () => {
    const writes: string[] = []
    await withAPI((request, route) => {
      if (request.method === "GET") return Response.json({ ...parent, status: "completed", conclusion: "cancelled" })
      writes.push(route)
      return new Response(null, { status: 202 })
    }, async (client) => {
      await expect(watchReleaseDeadline(client, { releaseRunID: 41, currentRunID: 72, attempt: 1, resultJob: WEBSITE_RESULT_JOB }, {
        now: () => started, sleep: async () => {},
      })).rejects.toMatchObject({ code: "RELEASE_PARENT_TERMINATED" })
    })
    expect(writes).toEqual(["actions/runs/72/cancel"])
  })

  test("the terminal result closes the deadline watcher as soon as the release settles", async () => {
    await withAPI((_request, route) => Response.json(route === "actions/runs/41" ? parent : {
      jobs: [{ name: RELEASE_RESULT_JOB, status: "completed", conclusion: "success" }],
    }), async (client) => {
      let now = started + 15 * 60_000
      await watchReleaseDeadline(client, { releaseRunID: 41, currentRunID: 41, attempt: 1, resultJob: RELEASE_RESULT_JOB }, {
        now: () => now, sleep: async (milliseconds) => { now += milliseconds },
      })
      expect({ state: "settled", elapsed: now - started }).toEqual({ state: "settled", elapsed: 15 * 60_000 })
    })
  })

  test("a failed terminal job fails the deadline owner so failed-job reruns include it", async () => {
    await withAPI((_request, route) => Response.json(route === "actions/runs/41" ? parent : {
      jobs: [{ name: RELEASE_RESULT_JOB, status: "completed", conclusion: "failure" }],
    }), async (client) => {
      await expect(watchReleaseDeadline(client, { releaseRunID: 41, currentRunID: 41, attempt: 1, resultJob: RELEASE_RESULT_JOB }, {
        now: () => started, sleep: async () => {},
      })).rejects.toMatchObject({ code: "RELEASE_RESULT_FAILED" })
    })
  })

  test("both deadline owners settle queued aggregate jobs in the last twenty minutes", async () => {
    for (const [currentRunID, resultJob] of [[41, RELEASE_RESULT_JOB], [72, WEBSITE_RESULT_JOB]] as const) {
      let now = started + 52 * 60_000
      let reads = 0
      await withAPI((_request, route) => {
        if (route === "actions/runs/41") return Response.json(parent)
        reads += 1
        return Response.json({ jobs: [{
          name: resultJob,
          status: reads === 1 ? "queued" : "completed",
          conclusion: reads === 1 ? null : "success",
        }] })
      }, async (client) => {
        const result = await watchReleaseDeadline(client, { releaseRunID: 41, currentRunID, attempt: 1, resultJob }, {
          now: () => now, sleep: async (milliseconds) => { now += milliseconds },
        })
        expect(result).toEqual({
          releaseRunID: 41, currentRunID, elapsedMs: 52 * 60_000 + 10_000, budgetMs: 60 * 60_000,
        })
      })
    }
  })

  test("both deadline owners settle the same attempt after a temporary job read error", async () => {
    for (const [currentRunID, resultJob] of [[41, RELEASE_RESULT_JOB], [72, WEBSITE_RESULT_JOB]] as const) {
      let now = started + 52 * 60_000
      const observedRoutes: string[] = []
      const jobRoute = `actions/runs/${currentRunID}/attempts/2/jobs?per_page=100&page=1`
      await withAPI((_request, route) => {
        if (route === "actions/runs/41") return Response.json(parent)
        observedRoutes.push(route)
        if (observedRoutes.length === 1) return new Response(null, { status: 500 })
        return Response.json({ jobs: [{ name: resultJob, status: "completed", conclusion: "success" }] })
      }, async (client) => {
        const result = await watchReleaseDeadline(client, { releaseRunID: 41, currentRunID, attempt: 2, resultJob }, {
          now: () => now, sleep: async (milliseconds) => { now += milliseconds },
        })
        expect(result).toEqual({
          releaseRunID: 41, currentRunID, elapsedMs: 52 * 60_000 + 10_000, budgetMs: RELEASE_BUDGET_MS,
        })
      })
      expect(observedRoutes).toEqual([jobRoute, jobRoute])
    }
  })

  test("release cancellation terminates the recorded website run", async () => {
    const writes: string[] = []
    await withAPI((request, route) => {
      if (request.method === "GET") return Response.json(website)
      writes.push(route)
      return new Response(null, { status: 202 })
    }, async (client) => { await cancelReleaseWebsite(client, 72) })
    expect(writes).toEqual(["actions/runs/72/cancel"])
  })

  test("API and run identity failures retain their typed error contracts", async () => {
    await withAPI((_request, route) => route.endsWith("/41") ? Response.json(website) : new Response(null, { status: 503 }), async (client) => {
      await expect(readReleaseRun(client, 41)).rejects.toMatchObject({ code: "RELEASE_RUN_ID_MISMATCH" })
      await expect(readReleaseRun(client, 99)).rejects.toMatchObject({ code: "RELEASE_API_ERROR" })
    })
  })
})

test("website observation honors provider retry timing and recovers from a timed-out read", async () => {
  let now = started
  const waits: number[] = []
  let reads = 0
  const client = githubActionsClient("owner/repo", "fixture-token", (async (url) => {
    if (String(url).endsWith("/41")) return Response.json(parent)
    expect(String(url)).toBe("https://api.github.com/repos/owner/repo/actions/runs/72")
    if (++reads === 1) return new Response(null, { status: 429, headers: { "Retry-After": "12" } })
    if (reads === 2) throw new DOMException("request timed out", "TimeoutError")
    return Response.json({ ...website, status: "completed", conclusion: "success" })
  }) as typeof fetch)
  const result = await waitForReleaseWebsite(client, { releaseRunID: 41, websiteRunID: 72 }, {
    now: () => now, sleep: async ms => { waits.push(ms); now += ms },
  })
  expect([result.id, result.conclusion, waits]).toEqual([72, "success", [12000, 10000]])
})

test("rate reset beyond the original deadline reaches the cancellation owner", async () => {
  const deadline = started + RELEASE_BUDGET_MS
  let now = deadline - 15_000
  const actions: string[] = []
  await withAPI((request, route) => {
    if (request.method === "POST") {
      actions.push(route)
      return new Response(null, { status: 202 })
    }
    if (route === "actions/runs/41") return Response.json(parent)
    return new Response(null, { status: 403, headers: {
      "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(deadline / 1000 + 90),
    } })
  }, async client => {
    await expect(watchReleaseDeadline(client, { releaseRunID: 41, currentRunID: 41, attempt: 1, resultJob: RELEASE_RESULT_JOB }, {
      now: () => now, sleep: async ms => { actions.push(String(ms)); now += ms },
    })).rejects.toMatchObject({ code: "RELEASE_BUDGET_EXHAUSTED" })
  })
  expect(actions).toEqual(["15000", "actions/runs/41/cancel"])
})

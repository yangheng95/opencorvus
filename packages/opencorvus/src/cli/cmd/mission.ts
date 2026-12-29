import { commands } from "../command-info"
import type { Argv } from "yargs"
import { EOL } from "os"
import { randomUUID } from "node:crypto"
import { cmd } from "./cmd"
import { local, number, stateLabel, language } from "../interactive/i18n"
import {
  coerceSingleString,
  parseCliCursorTimestamp,
  parseCliPageLimit,
  withAttachOptions,
} from "./attach-options"

/**
 * Mission and Expert Squad orchestration for hosts that drive a running server
 * over HTTP.
 *
 * A Mission is the Expert Squad surface: it holds an immutable squad snapshot
 * and coordinates the Tasks the squad dispatches. `opencorvus run` never
 * touches it, so without these commands an Agent Skills host can only create
 * bare Tasks and never reach squad orchestration.
 */
export const MissionCommand = cmd({
  ...commands.mission,
  builder: (yargs: Argv) =>
    yargs
      .command(MissionSquadsCommand)
      .command(MissionListCommand)
      .command(MissionCreateCommand)
      .command(MissionDispatchCommand)
      .command(MissionSendCommand)
      .command(MissionStatusCommand)
      .command(MissionAbortCommand)
      .demandCommand(),
  async handler() {},
})

const MissionSquadsCommand = cmd({
  command: "squads",
  describe: local("list Expert Squad IDs that a Mission can hold", "列出使命可用的专家团标识"),
  builder: (yargs: Argv) =>
    withAttachOptions(yargs)
      .option("pillar", {
        type: "string",
        requiresArg: true,
        choices: ["code", "work"] as const,
        describe: local("restrict to squads declared for this product pillar", "按产品类型筛选专家团"),
      })
      .option("query", {
        type: "string",
        requiresArg: true,
        describe: local("free-text search over squad declarations", "搜索专家团声明"),
      })
      .option("cursor", {
        type: "string",
        requiresArg: true,
        describe: local("continue a previous page (search returns at most 20 entries)", "继续上一页（每页最多 20 条）"),
      }),
  handler: async (args) => {
    const { attach } = await import("./attach")
    const server = attach(args)
    const page = await server.result(
      "expert squad search",
      server.client.expertSquad.search({
        productPillar: args.pillar,
        query: args.query,
        cursor: args.cursor,
      }),
    )

    if (args.format === "json") {
      console.log(JSON.stringify(page, null, 2))
      return
    }

    if (page.entries.length === 0) {
      console.log(local("No Expert Squads matched", "没有匹配的专家团，请调整搜索条件。"))
      return
    }

    const lines = page.entries.map((entry) => {
      const pillars = entry.product_pillars.join("/")
      const origin = entry.built_in ? local("built-in", "内置") : local("installed", "已安装")
      return `${entry.id}  [${pillars}] (${origin})  ${entry.display_label}`
    })
    // The page is deliberately bounded server-side; saying so keeps a host from
    // reporting a truncated list as the complete inventory.
    lines.push(EOL + number(page.entries.length) + " / " + number(page.total_count))
    if (page.next_cursor) lines.push(local("Next page ", "下一页 ") + "--cursor " + page.next_cursor)
    console.log(lines.join(EOL))
  },
})

const MissionListCommand = cmd({
  command: "list",
  aliases: ["ls"],
  describe: local("list Missions", "列出使命"),
  builder: (yargs: Argv) =>
    withAttachOptions(yargs)
      .option("search", {
        type: "string",
        requiresArg: true,
        coerce: coerceSingleString("--search"),
        describe: local("filter Missions by title, Mission ID, or directory", "按标题、使命标识或目录筛选使命"),
      })
      .option("limit", {
        type: "string",
        requiresArg: true,
        coerce: (raw: unknown) => parseCliPageLimit(raw, "--limit"),
        describe: local("maximum Missions to return (1-200)", "最大返回使命数（1 至 200）"),
      })
      .option("cursor-updated", {
        type: "string",
        requiresArg: true,
        coerce: (raw: unknown) => parseCliCursorTimestamp(raw, "--cursor-updated"),
        describe: local("cursor update time in milliseconds", "游标更新时间（毫秒）"),
      })
      .option("cursor-session-id", {
        type: "string",
        requiresArg: true,
        describe: local("cursor session ID", "游标会话标识"),
      })
      .option("archived", { type: "boolean", describe: local("include archived Missions", "包括已归档使命") }),
  handler: async (args) => {
    const { attach } = await import("./attach")
    const server = attach(args)
    const missions = await server.result(
      "mission list",
      server.client.mission.list({
        directory: args.dir === undefined ? undefined : server.directory,
        cursorUpdated: args.cursorUpdated,
        cursorSessionID: args.cursorSessionId,
        search: args.search,
        limit: args.limit,
        archived: args.archived === undefined ? undefined : args.archived ? "true" : "false",
      }),
    )

    if (args.format === "json") {
      console.log(JSON.stringify(missions, null, 2))
      return
    }

    if (missions.length === 0) {
      console.log(local("No Missions found", "暂无使命，可用 opencorvus mission create 创建。"))
      return
    }

    const showArchiveState = Boolean(args.archived) || missions.some((m) => m.archived !== undefined)
    console.log(
      missions
        .map((m) =>
          (showArchiveState
            ? [
                m.missionID,
                stateLabel(m.productPillar),
                m.archived !== undefined ? local("Archived", "已归档") : local("Active", "活跃"),
                m.title,
              ]
            : [m.missionID, stateLabel(m.productPillar), m.title]
          ).join("  "),
        )
        .join(EOL),
    )
  },
})

const MissionCreateCommand = cmd({
  command: "create",
  describe: local("create a Mission draft without invoking a model", "创建使命草稿，不调用模型"),
  builder: (yargs: Argv) =>
    withAttachOptions(yargs)
      .option("pillar", {
        type: "string",
        choices: ["code", "work"] as const,
        describe: local(
          "code for repository work, work for research and knowledge artifacts",
          "代码仓库使用 code，研究和知识产物使用 work",
        ),
        demandOption: true,
      })
      .option("title", { type: "string", describe: local("Mission title", "使命标题"), demandOption: true })
      .option("request-id", {
        type: "string",
        requiresArg: true,
        describe: local("stable ID for retries of this draft", "重试草稿所用的稳定标识"),
      })
      .option("request", {
        type: "string",
        describe: local("operator request held as the pending prompt", "待发送的操作员请求"),
        demandOption: true,
      })
      .option("squad", {
        type: "string",
        array: true,
        describe: local(
          "Expert Squad ID to hold in the Mission's immutable snapshot (repeatable)",
          "写入使命不可变快照的专家团标识（可重复）",
        ),
      }),
  handler: async (args) => {
    const { attach, printAttachedResult } = await import("./attach")
    const server = attach(args)
    const mission = await server.result(
      "mission create",
      server.client.mission.createDraft({
        requestID: args.requestId,
        productPillar: args.pillar,
        title: args.title,
        request: args.request,
        expertSquadIDs: args.squad,
      }),
    )
    printAttachedResult(
      args.format,
      mission,
      [local("Created mission draft", "已创建使命草稿"), mission.missionID, stateLabel(mission.productPillar)].join(
        " · ",
      ),
      "opencorvus mission dispatch " + mission.missionID,
    )
    // The draft holds the prompt but invokes nothing; without this the caller
    // can reasonably believe work has started.
  },
})

const MissionDispatchCommand = cmd({
  command: "dispatch <missionID>",
  describe: local("dispatch a Mission draft's pending prompt", "派送使命草稿的待处理请求"),
  builder: (yargs: Argv) =>
    withAttachOptions(yargs)
      .positional("missionID", { describe: local("Mission ID", "使命标识"), type: "string", demandOption: true })
      .option("model", {
        type: "string",
        describe: local("model to use in the format provider/model", "模型，格式为 provider/model"),
      })
      .option("request-id", {
        type: "string",
        describe: local(
          "idempotency key; replaying it with changed facts is rejected as a conflict",
          "幂等键，相同键的请求内容必须一致",
        ),
      }),
  handler: async (args) => {
    const { attach, printAttachedResult } = await import("./attach")
    const server = attach(args)
    const result = await server.result(
      "mission dispatch",
      server.client.mission.dispatch({
        missionID: args.missionID,
        model: args.model,
        requestID: args.requestId,
      }),
    )
    printAttachedResult(
      args.format,
      result,
      [local("Dispatched mission", "已派送使命"), result.missionID, result.sessionID].join(" · "),
      local("Check progress with opencorvus mission status.", "使用 opencorvus mission status 查看使命与任务进度。"),
    )
  },
})

const MissionSendCommand = cmd({
  command: "send",
  describe: local("start or resume a Mission with a prompt in one step", "用提示词启动或继续使命"),
  builder: (yargs: Argv) =>
    withAttachOptions(yargs)
      .option("pillar", {
        type: "string",
        choices: ["code", "work"] as const,
        describe: local(
          "code for repository work, work for research and knowledge artifacts",
          "代码仓库使用 code，研究和知识产物使用 work",
        ),
        demandOption: true,
      })
      .option("text", {
        type: "string",
        describe: local("prompt to deliver to the Mission", "发送给使命的提示词"),
        demandOption: true,
      })
      .option("mission-id", {
        type: "string",
        describe: local("resume this Mission; omit to start a new one", "继续指定使命，省略时新建"),
      })
      .option("squad", {
        type: "string",
        array: true,
        describe: local(
          "Expert Squad ID (repeatable); must match the snapshot when resuming",
          "专家团标识（可重复），恢复时须匹配快照",
        ),
      })
      .option("model", {
        type: "string",
        describe: local("model to use in the format provider/model", "模型，格式为 provider/model"),
      })
      .option("request-id", {
        type: "string",
        describe: local(
          "idempotency key; replaying it with changed facts is rejected as a conflict",
          "幂等键，相同键的请求内容必须一致",
        ),
      }),
  handler: async (args) => {
    const { attach, printAttachedResult } = await import("./attach")
    const server = attach(args)
    const result = await server.result(
      "mission send",
      server.client.mission.wake({
        productPillar: args.pillar,
        text: args.text,
        missionID: args.missionId,
        expertSquadIDs: args.squad,
        model: args.model,
        requestID: args.requestId ?? randomUUID(),
      }),
    )
    const verb = result.created ? local("Started", "已启动") : local("Resumed", "已继续")
    printAttachedResult(
      args.format,
      result,
      [verb, result.missionID, result.sessionID].join(" · "),
      local("Check progress with opencorvus mission status.", "使用 opencorvus mission status 查看使命与任务进度。"),
    )
  },
})

const MissionStatusCommand = cmd({
  command: "status <missionID>",
  describe: local("read the Mission and Task status snapshot", "读取使命及任务状态快照"),
  builder: (yargs: Argv) =>
    withAttachOptions(yargs).positional("missionID", {
      describe: local("Mission ID", "使命标识"),
      type: "string",
      demandOption: true,
    }),
  handler: async (args) => {
    const { attach } = await import("./attach")
    const server = attach(args)
    const status = await server.result("mission status", server.client.mission.status({ missionID: args.missionID }))

    // The durable activity cursor is the honest "is anything still moving"
    // signal; a host polling status alone cannot distinguish a settled
    // Mission from one between turns.
    const activity = await server.result(
      "mission activity cursor",
      server.client.mission.activityCursor({ missionID: args.missionID }),
    )
    if (args.format === "json") {
      console.log(JSON.stringify({ status, activity }, null, 2))
      return
    }

    console.log(
      [
        [status.missionID, stateLabel(status.status), status.title].join("  "),
        [
          local("Activity cursor", "活动游标"),
          activity.id,
          new Date(activity.time_updated).toLocaleString(language()),
        ].join("  "),
        ...status.tasks.map((task) => [task.taskID, stateLabel(task.status), task.title].join("  ")),
      ].join(EOL),
    )
  },
})

const MissionAbortCommand = cmd({
  command: "abort <missionID>",
  describe: local("abort the active Mission session loop", "中止运行中的使命会话"),
  builder: (yargs: Argv) =>
    withAttachOptions(yargs)
      .positional("missionID", { describe: local("Mission ID", "使命标识"), type: "string", demandOption: true })
      .option("reason", {
        type: "string",
        describe: local("operator-visible reason recorded with the abort", "记录中止原因，操作员可见"),
        demandOption: true,
      }),
  handler: async (args) => {
    const { attach, printAttachedResult } = await import("./attach")
    const server = attach(args)
    const result = await server.result(
      "mission abort",
      server.client.mission.abort({
        missionID: args.missionID,
        reason: args.reason,
        surface: "api",
      }),
    )
    printAttachedResult(args.format, result, local("Aborted mission ", "已中止使命 ") + args.missionID)
  },
})

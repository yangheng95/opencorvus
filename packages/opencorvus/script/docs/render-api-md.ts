#!/usr/bin/env bun
import path from "node:path"
import fs from "node:fs"
import {
  bootstrapIsolatedTestRuntime,
  isolatedTestChildEnvironment,
  removeIsolatedTestRuntime,
} from "@opencorvus-ai/util/test-runtime-environment"

type GroupCfg = {
  title_en: string
  title_zh: string
  order: number
  merge_into?: string
}

type I18n = {
  title_en: string
  title_zh: string
  auth_en_lead: string
  auth_zh_lead: string
  directory_scope_en_heading: string
  directory_scope_zh_heading: string
  directory_scope_en_lead: string
  directory_scope_zh_lead: string
  generated_lead_en: string
  generated_lead_zh: string
  section_endpoints_en: string
  section_endpoints_zh: string
  method_en: string
  method_zh: string
  path_en: string
  path_zh: string
  summary_en: string
  summary_zh: string
  opid_en: string
  opid_zh: string
  no_summary_en: string
  no_summary_zh: string
  groups: Record<string, GroupCfg>
}

type Op = {
  method: string
  path: string
  operationId: string
  summary?: string
  requestBodyFields: string[]
  requiredQueryFields: string[]
  errorNames: string[]
}

type Group = {
  key: string
  title_en: string
  title_zh: string
  order: number
  ops: Op[]
}

const HTTP_METHODS = ["get", "post", "put", "delete", "patch"] as const

const REPO_ROOT = path.resolve(import.meta.dir, "..", "..", "..", "..")
const I18N_PATH = path.join(import.meta.dir, "i18n.json")
const OUT_EN = path.join(REPO_ROOT, "packages", "web", "src", "content", "docs", "reference", "api.mdx")
const OUT_ZH = path.join(REPO_ROOT, "packages", "web", "src", "content", "docs", "zh-cn", "reference", "api.mdx")

function loadJson<T>(p: string): T {
  return JSON.parse(fs.readFileSync(p, "utf8").replace(/^\uFEFF/, "")) as T
}

function firstSegment(p: string): string {
  const trimmed = p.replace(/^\//, "")
  const seg = trimmed.split("/")[0] ?? "misc"
  return seg.toLowerCase()
}

type DocumentSpec = Awaited<ReturnType<typeof import("../../src/cli/cmd/generate").generateOpenApiSpec>>
type Operation = NonNullable<NonNullable<DocumentSpec["paths"]>[string]["get"]>
function requestBodyFields(op: Operation, schemas: Record<string, unknown>): string[] {
  const body = op.requestBody
  const schema = body && "content" in body ? body.content?.["application/json"]?.schema : undefined
  if (!schema || typeof schema !== "object") return []
  return Array.from(requestSchemaPropertyNames(schema, schemas)).sort()
}

export function requestSchemaPropertyNames(
  schema: unknown,
  schemas: Record<string, unknown>,
  out = new Set<string>(),
  visited = new Set<string>(),
): Set<string> {
  if (!schema || typeof schema !== "object") return out
  const node = schema as Record<string, unknown>
  const ref = node.$ref
  const prefix = "#/components/schemas/"
  if (typeof ref === "string" && ref.startsWith(prefix) && !visited.has(ref)) {
    visited.add(ref)
    const name = ref.slice(prefix.length).replaceAll("~1", "/").replaceAll("~0", "~")
    if (Object.hasOwn(schemas, name)) requestSchemaPropertyNames(schemas[name], schemas, out, visited)
  }
  if (node.properties && typeof node.properties === "object" && !Array.isArray(node.properties)) {
    for (const name of Object.keys(node.properties)) out.add(name)
  }
  for (const key of ["anyOf", "oneOf", "allOf"] as const) {
    const branches = node[key]
    if (!Array.isArray(branches)) continue
    for (const branch of branches) requestSchemaPropertyNames(branch, schemas, out, visited)
  }
  return out
}

function schemaRefName(ref: string): string {
  return ref.split("/").at(-1) ?? ref
}

function namedErrorNamesFromSchema(schema: unknown, out = new Set<string>()): Set<string> {
  if (!schema || typeof schema !== "object") return out
  const node = schema as {
    $ref?: string
    properties?: { name?: { const?: unknown } }
    anyOf?: unknown[]
    oneOf?: unknown[]
    allOf?: unknown[]
  }
  if (typeof node.$ref === "string") out.add(schemaRefName(node.$ref))
  const nameConst = node.properties?.name?.const
  if (typeof nameConst === "string") out.add(nameConst)
  for (const key of ["anyOf", "oneOf", "allOf"] as const) {
    if (Array.isArray(node[key])) {
      for (const child of node[key]) namedErrorNamesFromSchema(child, out)
    }
  }
  return out
}

function responseErrorNames(op: Operation): string[] {
  const names = new Set<string>()
  for (const [status, response] of Object.entries(op?.responses ?? {})) {
    if (!/^[45]\d\d$/.test(status)) continue
    const schema = response && "content" in response ? response.content?.["application/json"]?.schema : undefined
    namedErrorNamesFromSchema(schema, names)
  }
  return Array.from(names).sort()
}

function collectOps(spec: DocumentSpec): Op[] {
  const out: Op[] = []
  for (const [pth, item] of Object.entries(spec.paths ?? {})) {
    for (const m of HTTP_METHODS) {
      const op = item?.[m]
      if (!op || typeof op !== "object") continue
      if (!op.operationId) throw new Error(`OpenAPI operation ${m.toUpperCase()} ${pth} is missing operationId`)
      out.push({
        method: m.toUpperCase(),
        path: pth,
        operationId: op.operationId,
        summary: typeof op.summary === "string" ? op.summary : undefined,
        requestBodyFields: requestBodyFields(op, spec.components?.schemas ?? {}),
        requiredQueryFields:
          op.operationId === "file.delete"
            ? (op.parameters ?? []).flatMap((param) =>
                "in" in param && param.in === "query" && param.required ? [param.name] : [],
              )
            : [],
        errorNames: responseErrorNames(op),
      })
    }
  }
  return out
}

function groupOps(ops: Op[], i18n: I18n): Group[] {
  const map = new Map<string, Group>()
  const cfgs = i18n.groups
  for (const op of ops) {
    const seg = firstSegment(op.path)
    let cfg = cfgs[seg]
    let key = seg
    if (!cfg) {
      throw new Error(`API docs i18n missing route group for first path segment "${seg}" from ${op.method} ${op.path}`)
    }
    if (cfg?.merge_into) {
      key = cfg.merge_into
      cfg = cfgs[key]
      if (!cfg) {
        throw new Error(`API docs i18n group "${seg}" merges into missing group "${key}"`)
      }
    }
    if (typeof cfg.order !== "number") {
      throw new Error(`API docs i18n group "${key}" is missing numeric order`)
    }
    let group = map.get(key)
    if (!group) {
      group = {
        key,
        title_en: cfg.title_en,
        title_zh: cfg.title_zh,
        order: cfg.order,
        ops: [],
      }
      map.set(key, group)
    }
    group.ops.push(op)
  }
  for (const g of map.values()) {
    g.ops.sort((a, b) => {
      if (a.path !== b.path) return a.path < b.path ? -1 : 1
      return a.method < b.method ? -1 : 1
    })
  }
  return Array.from(map.values()).sort((a, b) => {
    if (a.order !== b.order) return a.order - b.order
    return a.title_en < b.title_en ? -1 : 1
  })
}

function evolutionSummaries(scope: "global" | "gateway") {
  const actions = {
    "asset": "读取指定作用域内的基因组资产",
    "editAsset": "编辑基因组资产",
    "conversations": "列出网关演化对话",
    "conversation": "读取网关演化对话及当前部署操作",
    "conversationStream": "流式读取网关演化对话",
    "events": "按顺序读取演化审计事件",
    "evolve": "启动基因组演化",
    "generationDiff": "读取指定代际的 Git 差异",
    "generations": "列出基因组代际",
    "logs": "列出持久化的演化操作审计日志",
    "operation": "查看演化操作及用量",
    "cancelOperation": "取消演化操作",
    "overview": "获取运行框架的基因组概览",
    "updatePolicy": "更新演化策略",
    "promote": "提升候选版本",
    "revert": "撤销演化变更",
    "rollback": "回滚基因组版本",
    "skills": "列出已提炼和演化的技能及遥测数据",
    "skillAction": "对演化技能执行操作",
    "resolveBudget": "审计结算不确定费用或确认超报价冻结",
  }
  return Object.fromEntries(Object.entries(actions).map(([id, summary]) => [`${scope}.rsi.${id}`, summary]))
}

// Operation IDs stay stable when a route changes path or its English summary is edited.
const chineseReference: Record<string, { title: string; summaries: Record<string, string> }> = {
  "space": {
    title: "产物空间（Artifact Space）",
    summaries: {
      "space.listArtifacts": "分页查询跨会话聚合的产物空间列表与分面统计",
      "space.getArtifact": "读取单条产物空间记录的元数据与定位信息",
      "space.setArtifactPin": "置顶或取消置顶指定产物空间条目",
    },
  },
  "global": {
    title: "全局",
    summaries: {
      "event.subscribe": "订阅事件",
      "global.agents.list": "列出可在全局配置中选择的主助手",
      "global.automations.list": "列出定时自动化任务",
      "global.automations.create": "创建定时自动化任务",
      "global.automations.delete": "删除定时自动化任务",
      "global.automations.update": "更新定时自动化任务",
      "global.automations.fires": "列出定时任务的触发记录",
      "global.automations.run": "立即运行定时任务",
      "global.automations.runs": "列出定时任务的目标执行记录",
      "global.browserExtension.download": "下载已配对的私有浏览器扩展压缩包",
      "global.browserExtension.install": "安装已配对的浏览器扩展文件",
      "global.browserExtension.openBrowser": "打开本机受支持的浏览器以便加载扩展",
      "global.browserExtension.pairingToken": "读取或轮换本地浏览器配对令牌",
      "global.browserExtension.reveal": "在文件管理器中显示已解压的扩展",
      "global.browserExtension.status": "读取本地浏览器扩展状态",
      "global.browserExtension.uninstall": "断开并移除已解压的浏览器扩展",
      "global.chat.create": "在临时项目中创建对话",
      "global.chat.start": "启动全局对话",
      "global.composerExpertSquads": "搜索全局输入框可选的专家团",
      "global.composerReferences": "列出全局输入框可用的引用",
      "global.config.get": "读取全局配置",
      "global.config.update": "更新全局配置",
      "global.dispose": "释放全局实例",
      "global.event": "获取全局事件",
      "global.health": "检查服务健康状态",
      "global.mcp.discovery.scan": "扫描全局外部 MCP 服务配置",
      "global.mcp.discovery.dismiss": "按指纹忽略全局 MCP 发现提示",
      "global.mcp.discovery.import": "将发现的外部 MCP 服务导入全局配置",
      "global.projects.anonymous": "创建匿名项目",
      "global.projects.checkDirectory": "检查现有工作区目录",
      "global.projects.discover": "查找本地 OpenCorvus 项目",
      "global.providers.list": "列出新建全局任务可用的模型服务商",
      "global.providers.auth": "获取全局服务商认证方式",
      "global.providers.discover.models": "发现全局服务商模型",
      "global.providers.discovery.scan": "扫描全局服务商凭据、命令行工具和本地模型运行时",
      "global.providers.discovery.activate": "在全局启用发现的本地凭据或运行时",
      "global.providers.discovery.dismiss": "按指纹忽略全局服务商发现提示",
      "global.providers.models.refresh": "刷新全局已配置服务商的模型列表",
      "global.providers.refresh": "刷新全局服务商目录",
      "global.providers.remove": "删除全局服务商",
      "global.providers.account.usage": "查询全局服务商账户用量",
      "global.providers.auth.execute": "使用凭据完成全局服务商认证",
      "global.providers.auth.prompts": "获取全局服务商认证提示",
      "global.providers.oauth.authorize": "发起全局服务商订阅授权",
      "global.providers.oauth.callback": "完成全局服务商订阅授权",
      "global.providers.oauth.cancel": "取消待处理的服务商授权",
      "global.providers.test": "测试全局服务商连接",
      "global.publication.list": "列出持久化发布记录",
      "global.publication.read": "读取持久化发布证据",
      "global.skill.install": "从技能市场来源全局安装技能",
      "global.skill.market": "列出全局技能市场条目",
      "global.skill.market.detail": "检查全局技能市场候选项",
      "global.skill.market.install": "全局安装已检查的技能市场候选项",
      "global.skill.market.search": "搜索全局技能市场",
      "task.global.list": "跨项目列出任务",
      "task.global.create": "在隐式项目中创建任务",
      "global.prepareStream": "准备界面事件流",
      "global.usage": "按自然周期获取服务商用量",
      "global.userMemory.get": "读取全局个人偏好及显式偏好笔记",
      "global.userMemory.update": "校验修订版本并更新个人偏好文档",
      "global.userMemory.addNote": "添加跨项目偏好笔记并写入全局记忆",
      "global.userMemory.deleteNote": "删除跨项目偏好笔记并同步全局记忆",
      "global.userMemory.organize": "根据有效偏好信号和笔记整理全局记忆",
      "global.webEmbedProbe": "检查网页是否允许在浏览器内嵌框架中显示",
      "global.welcomeSuggestions.get": "读取首页缓存的个性化入门建议",
      "global.welcomeSuggestions.refresh": "生成或刷新首页个性化入门建议",
      "global.work.create": "在临时项目中创建工作",
      "instance.dispose": "释放实例",
      "server.lifecycle": "读取一次服务生命周期记录",
      "log.read": "读取日志",
      "app.log": "批量写入日志",
      "log.export": "导出日志支持包",
      "log.files": "列出日志文件",
      "log.tail": "读取近期日志",
      "server.restart": "重启服务",
      "server.shutdown": "关闭服务",
      ...evolutionSummaries("global"),
    },
  },
  "auth": {
    title: "认证",
    summaries: {
      "auth.remove": "移除认证凭据",
      "auth.set": "设置认证凭据",
    },
  },
  "config": {
    title: "配置",
    summaries: {
      "command.list": "列出命令",
      "config.get": "读取配置",
      "config.update": "通过 JSON 合并补丁更新配置",
      "config.prompt": "列出提示词目录",
      "config.providers": "列出配置中的服务商",
      "config.proxy.test": "测试网络代理",
      "formatter.status": "获取格式化工具状态",
      "path.get": "读取路径",
    },
  },
  "project": {
    title: "项目与版本控制",
    summaries: {
      "project.list": "列出所有项目",
      "project.current.delete": "删除当前项目",
      "project.current": "读取当前项目",
      "project.current.update": "更新当前项目",
      "project.current.cleanupCandidates": "检查当前项目可清理的内容",
      "project.current.initGit": "在当前目录初始化 Git 仓库",
      "project.current.promoteAnonymous": "将当前匿名项目转为命名项目",
      "project.worktree.remove": "按目录和 occurrenceID 移除登记的工作树并报告保留的清理项",
      "project.current.worktrees": "列出当前项目的工作树",
      "project.update": "更新项目",
      "vcs.get": "读取版本控制信息",
      "vcs.switchBranch": "切换本地分支",
      "vcs.createBranch": "创建并切换到 Git 分支",
      "vcs.branches": "列出本地分支",
      "vcs.commit": "提交当前更改",
      "vcs.commitMessage.stream": "流式生成 Git 提交说明",
      "vcs.review": "解析代码审查的版本和差异统计",
      "vcs.diff": "读取版本差异",
      "vcs.discard": "丢弃所选工作树更改",
      "vcs.log": "列出近期 Git 提交",
      "vcs.push": "推送当前分支",
      "vcs.stage": "按文件路径或统一补丁暂存更改",
      "vcs.stashes": "列出 Git 储藏记录",
      "vcs.stashPush": "储藏工作树更改",
      "vcs.stashApply": "应用或弹出 Git 储藏",
      "vcs.stashDrop": "删除 Git 储藏",
      "vcs.status": "列出工作树和索引状态",
      "vcs.unstage": "按文件路径或统一补丁取消暂存",
    },
  },
  "lsp": {
    title: "语言服务",
    summaries: {
      "lsp.definition": "查找工作区内指定位置的定义，行列从 1 开始",
      "lsp.diagnostics": "检查文件或尚未保存的编辑缓冲区",
      "lsp.hover": "读取指定位置的类型信息和文档，行列从 1 开始",
      "lsp.problems": "检查至多 200 个工作区文件的错误和警告",
    },
  },
  "task": {
    title: "任务与编排",
    summaries: {
      "goal.delete": "删除目标",
      "goal.updateTitle": "更新目标标题",
      "interaction.reject": "拒绝交互请求",
      "interaction.reply": "回复交互请求",
      "mailbox.deleteMany": "删除选中的收件箱条目",
      "mailbox.list": "列出全局收件箱条目",
      "mailbox.readAll": "将全部有效条目标为已读",
      "mailbox.delete": "删除收件箱条目",
      "mailbox.acknowledge": "更新收件箱条目",
      "mission.list": "列出使命",
      "mission.createDraft": "创建使命草稿",
      "mission.wake": "唤醒使命助手",
      "mission.delete": "删除使命",
      "mission.abort": "中止使命",
      "mission.activityCursor": "读取使命持久化活动游标",
      "mission.setArchived": "归档或恢复使命",
      "mission.dispatch": "派发使命草稿",
      "mission.editDraft": "编辑使命草稿",
      "mission.projectArchive": "下载使命项目归档",
      "mission.status": "获取使命状态",
      "mission.rename": "重命名使命",
      "task.create": "创建任务",
      "task.delete": "删除任务",
      "task.get": "读取任务",
      "task.setArchived": "归档或恢复任务",
      "task.readConversationArtifact": "按指定范围读取任务交付物片段",
      "task.bindings": "列出任务绑定的渠道",
      "task.board": "读取任务看板",
      "task.brief": "获取任务简报",
      "browserPreview.taskTarget": "解析任务浏览器预览目标",
      "browserPreview.captureTaskTarget": "采集浏览器预览验证证据",
      "browserPreview.compareTaskTargetRegions": "将预览区域与来源视觉证据对比",
      "browserPreview.readTaskEvidence": "读取浏览器预览验证证据",
      "browserPreview.readTaskEvidenceArtifact": "读取预览区域对比产物",
      "browserPreview.readTaskEvidenceCapture": "读取预览证据截图",
      "browserPreview.selectTaskTarget": "设置任务浏览器预览目标",
      "task.updateBudget": "更新任务预算",
      "task.buildObservationContent": "读取指定范围的构建观察内容",
      "task.cancel": "取消任务",
      "task.conversation": "加载任务对话状态",
      "task.conversation.board": "刷新对话看板和近期执行摘要",
      "task.conversation.events": "分页读取任务对话回放事件",
      "task.conversation.history": "分页读取较早的任务对话记录",
      "task.conversation.session": "读取指定任务会话的对话记录",
      "task.debug.taskRootIngresses": "查看任务根入口调试信息",
      "task.events": "订阅任务事件",
      "task.interactions": "列出任务交互",
      "task.message": "处理任务消息",
      "task.operatorModelContext": "获取任务操作员的模型上下文",
      "task.progress": "查询任务进度",
      "task.projectArchive": "下载任务项目归档",
      "task.rewind": "回退可见的任务对话时间线",
      "task.clearRewindCursor": "清除任务对话可见性游标",
      "task.session.cancel": "取消任务助手会话",
      "task.session.operatorSteer": "通过操作员协调引导任务助手会话",
      "task.status": "获取任务状态",
      "task.updateTitle": "更新任务标题",
      "task.trace": "读取任务全部会话的助手跟踪事件",
      "task.transcript": "获取任务对话记录",
      "task.turnArtifacts": "将终态产物关联到所属任务轮次",
      "task.turnArtifactDetails": "按任务轮次或使命子任务目录读取已验证的交付记录",
      "task.list": "列出项目任务",
      "workLedger.list": "列出工作台账条目",
      "workLedger.listArchived": "列出已归档的工作台账条目",
      "workLedger.events": "订阅工作台账变更通知",
      "workLedger.setItemPinned": "置顶或取消置顶台账条目",
      "workLedger.setProjectPinned": "置顶或取消置顶台账项目",
      "workLedger.selection": "读取工作台账中选定的条目",
    },
  },
  "session": {
    title: "会话",
    summaries: {
      "session.list": "列出会话",
      "session.provision": "在新工作树中创建可按请求标识重取的独立助手会话",
      "session.create": "创建会话",
      "session.listGlobal": "跨项目列出会话",
      "session.status": "获取会话状态",
      "session.delete": "删除会话",
      "session.get": "读取会话",
      "session.update": "更新会话",
      "session.abort": "中止会话",
      "session.children": "列出子会话",
      "session.command": "发送命令",
      "session.composerPrediction": "为已完成的对话预测下一条可选消息",
      "session.config.get": "读取会话生效配置",
      "session.config.update": "更新会话配置覆盖项",
      "session.instructions": "列出会话指令来源",
      "session.context": "检查会话上下文诊断信息",
      "session.conversation": "加载会话对话状态",
      "session.conversation.history": "分页读取较早的会话记录",
      "session.diff": "获取消息差异",
      "session.events": "订阅会话事件",
      "session.fork": "创建会话分支",
      "session.forks": "列出会话分支",
      "session.harnessStream": "流式读取运行框架端口的实时事件",
      "session.inbox.clear": "清空会话收件箱中的待处理消息",
      "session.inbox.get": "获取会话收件箱队列",
      "session.inbox.enqueue": "向会话收件箱队列添加消息",
      "session.inbox.resume": "恢复暂停的会话收件箱",
      "session.inbox.remove": "移除待处理的收件箱条目",
      "session.inbox.update": "更新待处理的收件箱条目",
      "session.init": "初始化会话",
      "interactiveArtifact.readSessionArtifact": "读取会话交互式产物",
      "interactiveArtifact.eventsMcpApp": "订阅 MCP 应用能力变更",
      "interactiveArtifact.requestMcpApp": "转发 MCP 应用请求",
      "session.messages": "获取会话消息",
      "session.prompt": "发送消息",
      "session.deleteMessage": "删除消息",
      "session.message": "读取消息",
      "part.delete": "删除消息片段",
      "session.messagePart": "读取消息片段",
      "part.update": "更新消息片段",
      "session.nativeControlEvents": "订阅会话的浏览器和桌面控制权变更",
      "session.rewind": "预览或应用会话文件回退和对话分支",
      "session.shell": "运行终端命令",
      "session.sideChats": "列出旁支对话",
      "session.createSideChat": "打开旁支对话",
      "session.summarize": "生成会话摘要",
      "session.todo": "读取会话待办事项",
      "session.trace": "获取会话助手跟踪事件",
      "session.turnArtifacts": "将使命子任务产物关联到所属轮次",
      "session.usage": "读取会话用量",
    },
  },
  "continuous-goal": {
    title: "持续目标",
    summaries: {
      "continuousGoal.get": "读取持续目标",
      "continuousGoal.update": "更新持续目标",
      "continuousGoal.create": "创建持续目标",
    },
  },
  "coding": {
    title: "编程",
    summaries: {
      "coding.chat.session.create": "创建右侧栏聊天会话",
      "coding.chat.session.delete": "删除右侧栏聊天会话",
      "coding.chat.session.get": "接管右侧栏聊天会话",
      "coding.chat.session.update": "更新右侧栏聊天会话",
      "coding.chat.session.abort": "中止右侧栏聊天会话",
      "coding.chat.session.setArchived": "归档或恢复右侧栏聊天会话",
      "coding.chat.session.selection.update": "更新右侧栏聊天的任务选择",
      "coding.chat.sessions.list": "列出右侧栏聊天会话",
      "coding.cli.open": "打开编程命令行工具",
      "coding.cli.profiles": "列出已安装的编程命令行工具及配置问题",
      "coding.work.session.create": "创建右侧栏工作会话",
      "coding.work.session.delete": "删除右侧栏工作会话",
      "coding.work.session.get": "接管右侧栏工作会话",
      "coding.work.session.update": "更新右侧栏工作会话",
      "coding.work.session.abort": "中止右侧栏工作会话",
      "coding.work.session.setArchived": "归档或恢复右侧栏工作会话",
      "coding.work.session.selection.update": "更新右侧栏工作的任务选择",
      "coding.work.sessions.list": "列出右侧栏工作会话",
    },
  },
  "channel": {
    title: "渠道",
    summaries: {
      "channel.list": "列出渠道",
      "channel.attachment.create": "创建临时渠道附件链接",
      "channel.attachment.get": "读取临时渠道附件",
      "channel.delivery": "核对渠道出站分片并记录提供方回执",
      "channel.message": "处理渠道消息",
      "channel.messageInspect": "读取渠道原始接收证据",
      "channel.runtime": "获取受管渠道运行时",
      "channel.runtime.restart": "重启受管渠道运行时",
    },
  },
  "gateway": {
    title: "网关",
    summaries: {
      "gateway.capabilities": "列出网关能力",
      "gateway.channel.message": "处理网关渠道消息",
      "gateway.control.action": "执行网关控制操作",
      "gateway.control.message": "处理网关控制消息",
      "gateway.stats": "获取网关统计数据",
      ...evolutionSummaries("gateway"),
    },
  },
  "attachment": {
    title: "附件",
    summaries: {
      "attachment.create": "上传对话附件",
      "attachment.createDirectoryReference": "引用本地目录",
      "attachment.get": "获取任务附件",
      "attachment.reference": "读取已验证的附件引用",
    },
  },
  "panel": {
    title: "面板",
    summaries: {
      "panel.capabilities": "列出面板能力",
      "panel.knowledge.memory.list": "列出当前项目的记忆文件",
      "panel.knowledge.memory.search": "搜索记忆",
      "panel.knowledge.memory.delete": "删除记忆文件",
      "panel.knowledge.memory.get": "读取记忆文件的全部片段",
      "panel.message": "处理桌面面板消息",
      "panel.message.stream": "以流式方式处理桌面面板消息",
    },
  },
  "expert-squad": {
    title: "专家团",
    summaries: {
      "expertSquad.catalog": "解析当前专家团的能力投影",
      "expertSquad.configuration.get": "获取专家团配置",
      "expertSquad.configuration.update": "更新专家团配置",
      "expertSquad.diagnostics": "分页读取专家团发现诊断",
      "expertSquad.export": "导出专家团 ZIP 压缩包",
      "expertSquad.importExactFile": "导入指定修订版本的托管专家团压缩包",
      "expertSquad.importFile": "导入专家团 ZIP 压缩包",
      "expertSquad.importFolder": "导入专家团文件夹",
      "expertSquad.inspect": "检查指定专家团声明",
      "expertSquad.installPayload": "安装指定内置专家团",
      "expertSquad.inventoryStatus": "获取专家团清单状态",
      "expertSquad.market": "浏览内置专家团",
      "expertSquad.marketDetail": "检查指定内置专家团",
      "expertSquad.multicaPreview": "预览 Multica 团队导入结果",
      "expertSquad.multicaSquads": "列出 Multica 团队及专家团安装状态",
      "expertSquad.mutationRecovery": "读取留存的包变更证据",
      "expertSquad.releasePayload": "释放内置专家团包",
      "expertSquad.repairBundled": "替换已过期的内置专家团安装",
      "expertSquad.search": "搜索专家团声明",
      "expertSquad.settingsDetail": "加载指定专家团的完整设置声明",
      "expertSquad.uninstall": "卸载专家团包",
      "expertSquad.update": "更新已安装的专家团",
      "expertSquad.validateFolder": "验证专家团源文件夹",
    },
  },
  "mission-skill": {
    title: "使命技能",
    summaries: {
      "missionSkill.catalog": "列出使命技能",
      "missionSkill.directory": "准备使命技能目录",
      "missionSkill.settings": "检查使命技能设置",
    },
  },
  "chat": {
    title: "对话能力",
    summaries: {
      "chat.capability.get": "查看原生聊天能力",
      "chat.capability.update": "更新原生聊天能力分配",
      "work.capability.get": "查看原生工作能力",
      "work.capability.update": "更新原生工作能力分配",
    },
  },
  "skill": {
    title: "技能",
    summaries: {
      "app.agents": "列出主助手",
      "app.skills": "列出技能",
      "skill.directories": "获取技能目录",
      "skill.importFile": "导入拖放的技能来源",
      "skill.install": "安装或导入技能来源",
      "skill.installed": "列出已安装技能",
      "skill.issues": "列出技能目录问题",
      "skill.market": "列出技能市场",
      "skill.market.detail": "检查技能市场候选项",
      "skill.market.install": "安装已检查的技能市场候选项",
      "skill.market.search": "搜索技能市场",
      "skill.setMountOverride": "设置符合条件的技能挂载覆盖项",
      "skill.batchMountOverride": "为兼容的专家团成员批量挂载或卸载默认技能",
      "skill.mounts": "列出助手挂载的技能",
      "skill.policy": "设置技能权限策略",
      "skill.remove": "移除技能来源",
      "skill.update": "更新已安装的技能",
    },
  },
  "export": {
    title: "导出",
    summaries: {
      "export.session": "导出会话消息",
    },
  },
  "api": {
    title: "速记",
    summaries: {
      "quicknote.create": "创建速记",
    },
  },
  "browser": {
    title: "浏览器",
    summaries: {
      "browser.sessions": "列出对话中活跃的原生浏览器会话",
      "browser.open": "为对话打开浏览器会话",
      "browser.close": "关闭浏览器会话及其受管标签页",
      "browser.devtools": "在保留当前控制权的情况下读取标签页日志、请求和性能数据",
      "browser.devtoolsClear": "在保留当前控制权的情况下清除控制台、网络或全部遥测数据",
      "browser.eval": "由用户接管标签页并计算 JavaScript 表达式",
      "browser.input": "接管浏览器并发送输入或导航请求",
      "browser.inspect": "在保留当前控制权的情况下按视口坐标或 CSS 选择器检查元素",
      "browser.return": "将浏览器会话交还助手控制",
      "browser.screenshot": "截取并保存浏览器标签页的 PNG 图像",
      "browser.stream": "通过服务端发送事件流传输浏览器实时画面",
      "browser.tabs": "列出受管标签页、选中项、视口和导航历史",
      "browser.newTab": "打开并选中新标签页",
      "browser.attachTab": "连接并选中现有浏览器标签页",
      "browser.closeTab": "关闭标签页并返回剩余的选中项",
      "browser.selectTab": "选择活动标签页",
      "browser.takeover": "接管浏览器会话以协同浏览",
      "browser.viewport": "按 CSS 像素调整视口或恢复浏览器原生视口",
    },
  },
  "computer": {
    title: "桌面控制",
    summaries: {
      "computer.health": "检查原生桌面驱动状态及系统权限",
      "computer.return": "将桌面控制权交还助手",
      "computer.status": "获取桌面控制权归属",
      "computer.takeover": "接管当前桌面",
    },
  },
  "mcp": {
    title: "模型上下文协议（MCP）",
    summaries: {
      "mcp.remove": "移除项目 MCP 服务",
      "mcp.status": "获取 MCP 状态",
      "mcp.add": "添加 MCP 服务",
      "mcp.auth.remove": "移除 MCP 的 OAuth 授权",
      "mcp.auth.start": "发起 MCP 的 OAuth 授权",
      "mcp.auth.authenticate": "通过 OAuth 进行 MCP 认证",
      "mcp.auth.callback": "完成 MCP 的 OAuth 授权",
      "mcp.connect": "连接 MCP 服务",
      "mcp.disconnect": "断开 MCP 服务",
      "mcp.discovery.scan": "扫描外部 MCP 服务配置",
      "mcp.discovery.dismiss": "按指纹忽略外部 MCP 发现提示",
      "mcp.discovery.import": "导入已发现的外部 MCP 服务",
      "mcp.project.status": "获取项目自有 MCP 服务状态",
    },
  },
  "permission": {
    title: "权限",
    summaries: {
      "permission.list": "列出持久化的待处理权限请求",
      "permission.grants": "列出有效授权",
      "permission.revoke": "撤销有效授权",
      "permission.history": "列出权限台账历史",
      "permission.reply": "处理待决权限请求",
    },
  },
  "provider": {
    title: "模型服务商",
    summaries: {
      "provider.list": "列出服务商",
      "provider.auth": "获取服务商认证方式",
      "provider.discover.models": "发现兼容 OpenAI 接口的服务商模型",
      "provider.discovery.scan": "扫描本地服务商凭据、命令行工具和模型运行时",
      "provider.discovery.activate": "启用发现的本地服务商凭据或运行时",
      "provider.discovery.dismiss": "按指纹忽略服务商发现提示",
      "provider.models.refresh": "刷新已配置服务商的模型列表",
      "provider.refresh": "刷新服务商目录",
      "provider.remove": "删除项目服务商",
      "provider.account.usage": "获取服务商账户用量",
      "provider.auth.execute": "执行服务商凭据认证",
      "provider.auth.prompts": "获取认证提示",
      "provider.oauth.authorize": "发起 OAuth 授权",
      "provider.oauth.callback": "处理 OAuth 授权回调",
      "provider.oauth.cancel": "取消待处理的服务商授权",
      "provider.test": "测试服务商连接",
    },
  },
  "question": {
    title: "提问",
    summaries: {
      "question.list": "列出待处理的问题",
      "question.reject": "拒绝提问请求",
      "question.reply": "回复提问请求",
    },
  },
  "pty": {
    title: "伪终端",
    summaries: {
      "pty.list": "列出伪终端会话",
      "pty.create": "创建伪终端会话",
      "pty.remove": "移除伪终端会话",
      "pty.get": "读取伪终端会话",
      "pty.update": "更新伪终端会话",
      "pty.input": "写入伪终端输入",
      "pty.output": "流式读取伪终端输出",
      "terminal.open": "打开系统终端",
      "terminal.profiles": "列出系统终端配置",
    },
  },
  "find": {
    title: "文件与搜索",
    summaries: {
      "file.list": "列出文件",
      "file.replacePlan": "按行规划 ripgrep 替换，返回字节范围、计数、expectedRevision 和 expectedEntryIdentity",
      "file.stat": "读取文件条目身份和类型",
      "file.read": "读取文件",
      "file.write": "写入文件",
      "file.download": "下载原始文件",
      "file.delete": "删除文件项",
      "file.move": "移动文件项",
      "file.create": "创建文件项",
      "file.copy": "复制文件项",
      "file.readSource": "按绝对路径读取源文件",
      "file.status": "获取文件状态",
      "file.upload": "上传文件",
      "find.text": "查找文本",
      "find.files": "查找文件",
    },
  },
  "experimental": {
    title: "实验功能",
    summaries: {
      "experimental.eventschedule.list": "列出事件触发的任务",
      "experimental.eventschedule.create": "创建事件触发的任务",
      "experimental.eventschedule.delete": "取消事件触发的任务",
      "experimental.memory.get": "读取会话 MEMORY.MD 文档",
      "experimental.projectMemory.get": "读取整理后的项目 MEMORY.MD 上下文",
      "experimental.projectMemory.acknowledgeNotice": "确认项目记忆通知",
      "experimental.projectMemory.organize": "提取已结束会话的交接记录并整理项目记忆",
      "experimental.projectMemory.rolloutList": "列出或搜索当前项目的会话交接摘要",
      "experimental.projectMemory.rolloutDelete": "删除会话交接摘要并安排定向遗忘",
      "experimental.projectMemory.rolloutGet": "读取会话交接摘要的完整 Markdown 内容",
      "experimental.resource.list": "获取 MCP 资源",
      "experimental.taskplan.list": "列出会话任务",
      "tool.list": "列出工具",
      "tool.ids": "列出工具标识",
      "experimental.workspace.list": "列出工作区",
      "experimental.workspace.remove": "移除工作区",
      "experimental.workspace.create": "创建工作区",
      "worktree.remove": "按目录和 occurrenceID 移除工作树并报告保留的清理项",
      "worktree.list": "列出工作树",
      "worktree.create": "创建工作树",
      "worktree.reset": "重置工作树",
    },
  },
}

function chineseSummary(group: Group, op: Op) {
  const summary = chineseReference[group.key]?.summaries[op.operationId]
  if (!summary) throw new Error(`Missing Chinese API summary for ${group.key}/${op.operationId}`)
  return summary
}

type Lang = "en" | "zh"

function render(groups: Group[], i18n: I18n, lang: Lang): string {
  const isZh = lang === "zh"
  const title = isZh ? i18n.title_zh : i18n.title_en
  const description = isZh
    ? "HTTP API 参考--由生成的 OpenAPI 规格自动生成。"
    : "HTTP API reference--auto-generated from the generated OpenAPI spec."
  const generated = isZh ? i18n.generated_lead_zh : i18n.generated_lead_en
  const auth = isZh ? i18n.auth_zh_lead : i18n.auth_en_lead
  const directoryScopeHeading = isZh ? i18n.directory_scope_zh_heading : i18n.directory_scope_en_heading
  const directoryScopeLead = isZh ? i18n.directory_scope_zh_lead : i18n.directory_scope_en_lead
  const sec = isZh ? i18n.section_endpoints_zh : i18n.section_endpoints_en
  const m = isZh ? "方法" : i18n.method_en
  const p = isZh ? i18n.path_zh : i18n.path_en
  const sum = isZh ? i18n.summary_zh : i18n.summary_en
  const oid = isZh ? i18n.opid_zh : i18n.opid_en
  const noSummary = isZh ? i18n.no_summary_zh : i18n.no_summary_en

  const lines: string[] = []
  lines.push("---")
  lines.push(`title: ${title}`)
  lines.push(`description: ${JSON.stringify(description)}`)
  lines.push("---")
  lines.push("")
  lines.push(`> ${generated}`)
  lines.push("")
  lines.push(isZh ? "## 认证" : "## Authentication")
  lines.push("")
  lines.push(auth)
  lines.push("")
  lines.push(`## ${directoryScopeHeading}`)
  lines.push("")
  lines.push(directoryScopeLead)
  lines.push("")
  lines.push(`## ${sec}`)
  lines.push("")
  for (const g of groups) {
    const groupTitle = isZh ? chineseReference[g.key]!.title : g.title_en
    lines.push(`### ${groupTitle}`)
    lines.push("")
    lines.push(`| ${m} | ${p} | ${sum} | ${oid} |`)
    lines.push(`|---|---|---|---|`)
    for (const op of g.ops) {
      const summary = isZh ? chineseSummary(g, op) : (op.summary ?? "").trim() || noSummary
      lines.push(`| ${op.method} | \`${op.path}\` | ${escapeCell(withContract(summary, op, isZh))} | \`${op.operationId}\` |`)
    }
    lines.push("")
  }
  return lines.join("\n").replace(/\n+$/g, "") + "\n"
}

function withContract(summary: string, op: Op, isZh: boolean): string {
  const details: string[] = []
  if (op.requiredQueryFields.length) {
    const label = isZh ? "必填查询参数" : "Required query parameters"
    details.push(`${label} ${op.requiredQueryFields.map((name) => `\`${name}\``).join(", ")}`)
  }
  if (op.requestBodyFields.length > 0) {
    const label = isZh ? "请求体" : "Body"
    details.push(`${label}: ${op.requestBodyFields.map((name) => `\`${name}\``).join(", ")}`)
  }
  if (op.errorNames.length > 0) {
    const label = isZh ? "错误" : "Errors"
    details.push(`${label}: ${op.errorNames.map((name) => `\`${name}\``).join(", ")}`)
  }
  return details.length > 0 ? `${summary} ${details.join("; ")}.` : summary
}

function escapeCell(s: string): string {
  return s.replace(/\|/g, "\\|").replace(/\r?\n/g, " ")
}

export function writeOrCheck(
  filePath: string,
  content: string,
  mode: "write" | "check",
): { ok: boolean; diff?: string } {
  if (mode === "write") {
    if (fs.existsSync(filePath) && fs.readFileSync(filePath, "utf8") === content) return { ok: true }
    fs.mkdirSync(path.dirname(filePath), { recursive: true })
    fs.writeFileSync(filePath, content, "utf8")
    return { ok: true }
  }
  let onDisk = ""
  try {
    onDisk = fs.readFileSync(filePath, "utf8")
  } catch {
    return { ok: false, diff: `${filePath} does not exist` }
  }
  if (onDisk === content) return { ok: true }
  return {
    ok: false,
    diff: minimalDiff(filePath, onDisk, content),
  }
}

function minimalDiff(label: string, a: string, b: string): string {
  const aLines = a.split("\n")
  const bLines = b.split("\n")
  const max = Math.max(aLines.length, bLines.length)
  const out: string[] = [`--- ${label} (on disk)`, `+++ ${label} (regenerated)`]
  let shown = 0
  for (let i = 0; i < max && shown < 40; i++) {
    if (aLines[i] !== bLines[i]) {
      if (aLines[i] !== undefined) out.push(`-${i + 1}: ${aLines[i]}`)
      if (bLines[i] !== undefined) out.push(`+${i + 1}: ${bLines[i]}`)
      shown++
    }
  }
  if (shown >= 40) out.push("... (truncated, more diffs follow)")
  return out.join("\n")
}

async function main() {
  const { generateOpenApiSpec } = await import("../../src/cli/cmd/generate")
  const args = new Set(process.argv.slice(2))
  const mode: "write" | "check" = args.has("--check") ? "check" : "write"
  const spec = await generateOpenApiSpec()
  const i18n = loadJson<I18n>(I18N_PATH)
  const ops = collectOps(spec)
  const groups = groupOps(ops, i18n)
  const en = render(groups, i18n, "en")
  const zh = render(groups, i18n, "zh")
  const enRes = writeOrCheck(OUT_EN, en, mode)
  const zhRes = writeOrCheck(OUT_ZH, zh, mode)
  if (mode === "write") {
    console.log(
      `wrote: ${path.relative(REPO_ROOT, OUT_EN)} (${en.length} bytes, ${ops.length} ops, ${groups.length} groups)`,
    )
    console.log(`wrote: ${path.relative(REPO_ROOT, OUT_ZH)} (${zh.length} bytes)`)
    return
  }
  if (!enRes.ok || !zhRes.ok) {
    if (enRes.diff) console.error(enRes.diff)
    if (zhRes.diff) console.error(zhRes.diff)
    console.error("docs:check failed: regenerated output differs from on-disk markdown")
    process.exitCode = 1
    return
  }
  console.log(`docs:check ok (${ops.length} ops, ${groups.length} groups)`)
}

if (import.meta.main) {
  const runtime = await bootstrapIsolatedTestRuntime("runner")
  try {
    Object.assign(process.env, isolatedTestChildEnvironment(runtime))
    await main()
  } finally {
    await removeIsolatedTestRuntime(runtime)
  }
}

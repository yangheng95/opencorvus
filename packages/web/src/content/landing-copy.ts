import { generatedExpertSquadDistribution as squads } from "./expert-squad-distribution.generated"
import { generatedPlatformFacts } from "./platform-facts.generated"
import type { PublicLocale } from "./public-market"

export type SiteLocale = PublicLocale

export type LandingCta = { readonly label: string; readonly href: string; readonly variant: "primary" | "secondary" }

/** A capability card pairing a concrete user need with OpenCorvus's local architectural guarantee. */
export type LandingPillar = {
  readonly id: string
  readonly painTag?: string
  readonly title: string
  readonly body: string
  readonly evidenceLabel: string
  readonly evidenceValue: string
}

export type LandingStageStep = {
  readonly squad: string
  readonly summary: string
  readonly status: string
  readonly tone?: "done" | "audit"
}

export type LandingMetricItem = {
  readonly value: string
  readonly label: string
  readonly detail: string
}

export type LandingPositioningColumn = {
  readonly id: "copilots" | "cloud_agents" | "frameworks" | "opencorvus"
  readonly badge: string
  readonly title: string
  readonly subtitle: string
  readonly highlighted?: boolean
  readonly rows: readonly { readonly dimension: string; readonly value: string }[]
}

export type LandingCopy = {
  readonly meta: { readonly title: string; readonly description: string }
  readonly hero: {
    readonly eyebrow: string
    readonly titleLines: readonly [string, string]
    readonly description: string
    readonly ctas: readonly LandingCta[]
    /** The hero's download control. Labels only — the assets come from the release manifest. */
    readonly download: {
      readonly label: string
      /** Prefixed to the detected platform so the button still reads as an action. */
      readonly verb: string
      readonly detecting: string
      readonly menuLabel: string
      readonly allPlatforms: string
      readonly releaseNote: string
    }
    readonly stage: {
      readonly tabLabel: string
      readonly briefBadge: string
      readonly missionTitle: string
      readonly statusBadge: string
      readonly steps: readonly LandingStageStep[]
      readonly deliverablesLabel: string
      readonly deliverables: readonly string[]
      readonly telemetry: readonly string[]
    }
    readonly metricsLabel: string
    readonly metrics: readonly LandingMetricItem[]
    readonly terminalLabel: string
    readonly terminals: readonly { readonly id: string; readonly label: string; readonly lines: readonly string[] }[]
  }
  readonly positioning: {
    readonly eyebrow: string
    readonly title: string
    readonly lead: string
    readonly columns: readonly LandingPositioningColumn[]
  }
  readonly benchmark: {
    readonly eyebrow: string
    readonly title: string
    readonly lead: string
    readonly strictMetric: string
    readonly baselineLabel: string
    readonly baselineDetail: string
    readonly currentLabel: string
    readonly currentDetail: string
    readonly trackLabel: string
    readonly casesLabel: string
    readonly casesDetail: string
    readonly deltaLabel: string
    readonly deltaDetail: string
    readonly multiplierLabel: string
    readonly multiplierDetail: string
    readonly referenceEyebrow: string
    readonly referenceTitle: string
    readonly notRanking: string
    readonly note: string
  }
  readonly horizon: {
    readonly eyebrow: string
    readonly title: string
    readonly lead: string
    readonly breaks: readonly LandingPillar[]
  }
  readonly compose: {
    readonly eyebrow: string
    readonly title: string
    readonly lead: string
    readonly caseLabel: string
    readonly paperCaseLabel: string
    readonly missionPromptLabel: string
    readonly requirementsLabel: string
    readonly inputLabel: string
    readonly outputsLabel: string
    readonly overviewLabel: string
    readonly workflowLabel: string
    readonly tasksUnit: string
    readonly milestoneLabel: string
    readonly stageHeading: string
    readonly squadHeading: string
    readonly handoffHeading: string
    readonly squadsUnit: string
    readonly rolesUnit: string
    readonly rolesHeading: string
    readonly scale: {
      readonly summary: string
      readonly openSummary: string
      readonly hint: string
      readonly eyebrow: string
      readonly title: string
      readonly lead: string
      readonly stagesUnit: string
    }
    readonly moreLabel: string
    readonly cta: string
  }
}

const GITHUB = "https://github.com/yangheng95/opencorvus"

export const landingCopy: Record<PublicLocale, LandingCopy> = {
  "zh-cn": {
    meta: {
      title: "OpenCorvus · 本地工作区，可自选模型的办公与编码助手",
      description:
        "OpenCorvus 在本机保存工作区文件和会话记录。使用本机 Ollama 或 LM Studio 时，推理数据留在设备上。选择云端模型时，提示词和相关上下文会发送给你配置的服务商。",
    },
    hero: {
      eyebrow: "本地工作区 · 自选模型 · MIT 开源",
      titleLines: ["你的办公与编码助手", "从日常问答到长期项目。"],
      description:
        "在同一个工作区里修代码、整理报表、推进长期项目。文件和会话记录保存在本机。使用本机 Ollama 或 LM Studio 可让推理数据留在设备上。选择云端模型时，OpenCorvus 会将提示词和相关上下文发送给你配置的服务商。",
      ctas: [
        { label: "查看工作台演示 ↓", href: "#webui", variant: "secondary" },
        { label: "快速开始", href: "/start/quickstart/", variant: "secondary" },
        { label: "GitHub 源码", href: GITHUB, variant: "secondary" },
      ],
      download: {
        label: "下载桌面端",
        verb: "下载",
        detecting: "识别平台中…",
        menuLabel: "选择平台",
        allPlatforms: "全部平台与格式",
        releaseNote: "从 GitHub Release 下载",
      },
      stage: {
        tabLabel: "长短程本地双轨",
        briefBadge: "本地工作区 · Chat ↔ Mission 同台切换",
        missionTitle: "日常小事秒回不折腾，复杂大事把关不烂尾",
        statusBadge: "工作区写入隔离",
        steps: [
          {
            squad: "1 · 短程日常即办 (Chat · 秒级～分钟)",
            summary: "定位代码问题、运行单元测试，或把本地表格整理成带公式的 Excel 工作簿和汇报材料。",
            status: "秒级响应",
            tone: "done",
          },
          {
            squad: "2 · 按任务选择推理位置",
            summary: "本机模型可离线推理。切换到远程模型时，请求和相关文件片段会发往所选服务商。",
            status: "自选模型",
            tone: "audit",
          },
          {
            squad: "3 · 长程工程闭环 (Mission · 十分钟～数小时)",
            summary: "大项目自动拆解、SQLite 断点续跑、中途随时插话（Steer），由独立子 Agent 跑实测与截图验收兜底",
            status: "独立验真",
            tone: "done",
          },
        ],
        deliverablesLabel: "同一本地工作台覆盖编码与办公全交付",
        deliverables: ["本地代码重构与测试", "活公式 Excel (.xlsx)", "可编辑汇报 PPTX", "溯源报告与 PDF"],
        telemetry: ["MIT 100% 开源可审计", "支持离线与内网模型", "桌面端 / Web UI / CLI"],
      },
      metricsLabel: "核心产品能力支柱",
      metrics: [
        {
          value: "本机存储",
          label: "工作区文件与会话记录",
          detail: "文件保存在项目目录，会话记录写入本机 SQLite 数据库。模型请求的去向由你的配置决定。",
        },
        {
          value: "工作 + 编码",
          label: "不止改代码，也能做办公交付",
          detail: "代码调试重构与原生可重算公式 Excel、可编辑 PPTX、Word、出版级 PDF 一站打通",
        },
        {
          value: "短长程皆宜",
          label: "30 秒快问快办到数小时攻坚",
          detail: "Chat 模式轻快顺手；复杂任务同台切入 Mission 持久推进并带独立子 Agent 验收",
        },
        {
          value: `${generatedPlatformFacts.modelProviders} 家模型服务商`,
          label: "本地与云端模型可选",
          detail: `共 ${squads.total} 支专家团，其中 ${squads.embeddedAlreadyAvailable} 支内置，${squads.bundledMarketImportable} 支可从市场导入。`,
        },
      ],
      terminalLabel: "本地工作流与命令行启动",
      terminals: [
        {
          id: "serve",
          label: "本地启动 Web UI",
          lines: [
            "$ cd /path/to/your/private-workspace",
            "$ opencorvus serve",
            "",
            "→ 本地工作台 http://127.0.0.1:7878/ui/",
          ],
        },
        {
          id: "source",
          label: "源码构建",
          lines: [
            `$ git clone ${GITHUB}`,
            "$ cd opencorvus && bun install",
            "$ bun run --cwd packages/opencorvus build",
            "$ bun packages/opencorvus/src/index.ts doctor",
          ],
        },
      ],
    },
    positioning: {
      eyebrow: "市场横评 · 为什么做主力工作台",
      title: "兼顾本地隐私、办公编码与长短程体验",
      lead: "工作区保存在本机。你可以根据项目要求选择本机或远程模型，从日常表格处理切换到多人分工的长期开发任务。",
      columns: [
        {
          id: "cloud_agents",
          badge: "云端 SaaS",
          title: "云端通用办公 Agent",
          subtitle: "代表：Manus / 云端托管工作台",
          rows: [
            { dimension: "本地数据安全", value: "远程工作区在服务商的服务器上处理你提供的代码和表格" },
            { dimension: "工作 + 编码覆盖", value: "擅长生成演示网页与幻灯片，难直接读写本地工程仓库" },
            { dimension: "短长程任务适配", value: "短任务排队启动偏重；长任务闭源黑盒难中途精细干预" },
            { dimension: "模型与成本", value: "消耗平台固定积分，不支持接入企业内网或本地离线模型" },
          ],
        },
        {
          id: "copilots",
          badge: "纯编码工具",
          title: "编程 CLI / 编辑器插件",
          subtitle: "代表：Claude Code / Cursor / Cline",
          rows: [
            { dimension: "本地数据安全", value: "本地读写代码，但多绑定单一云端模型订阅或云端后台 VM" },
            { dimension: "工作 + 编码覆盖", value: "专注源码补丁，跨到活公式 Excel、PPTX 与正式报告即断层" },
            { dimension: "短长程任务适配", value: "分钟级交互顺手；长程复杂任务单 Agent 自判卷易丢约束" },
            { dimension: "模型与成本", value: "难按“规划 / 执行 / 验收”角色拆分混搭不同价位模型" },
          ],
        },
        {
          id: "frameworks",
          badge: "助理 / 开发库",
          title: "开源小助理与编排 SDK",
          subtitle: "代表：OpenClaw / LangGraph",
          rows: [
            { dimension: "本地数据安全", value: "支持本地部署，但沙箱隔离、权限粒度与工作树管理需自配" },
            { dimension: "工作 + 编码覆盖", value: "偏日常消息指令或底层代码接口，无内置专业 Office 与研发画布" },
            { dimension: "短长程任务适配", value: "短指令响应快；数小时跨阶段状态恢复与独立验收需自行开发" },
            { dimension: "模型与成本", value: "可自带密钥，需自行配置领域工作流" },
          ],
        },
        {
          id: "opencorvus",
          badge: "本地安全 · 长短皆宜",
          title: "OpenCorvus 工作台",
          subtitle: "MIT 开源 · 桌面端 / Web UI / CLI 一体",
          highlighted: true,
          rows: [
            { dimension: "本地数据安全", value: "文件与会话保存在本机。可离线推理，也可将上下文发送至所选远程服务商。" },
            { dimension: "工作 + 编码覆盖", value: "代码重构调试与活公式 Excel、PPTX、Word、溯源 PDF 同台直出" },
            { dimension: "短长程任务适配", value: "Chat 短任务秒回即办；Mission 长任务断点续跑 + 独立子 Agent 验收" },
            { dimension: "模型与成本", value: "可按角色选择本机模型或远程服务商，费用取决于模型与用量" },
          ],
        },
      ],
    },
    benchmark: {
      eyebrow: "实测结果",
      title: "Mission 把 Luna 的正确率提升到 {current}",
      lead: "{cases} 个 AutomationBench case，按严格通过标准计分；先看原始模型，再看 OpenCorvus 完整执行后的结果。",
      strictMetric: "严格正确率",
      baselineLabel: "原始 GPT-5.6 Luna",
      baselineDetail: "没有 OpenCorvus Mission 编排",
      currentLabel: "OpenCorvus Mission Base",
      currentDetail: "同一 Luna 模型 · {cases} case",
      trackLabel: "严格正确率从 {baseline} 提升到 {current}",
      casesLabel: "已评测 case",
      casesDetail: "本次冻结样本",
      deltaLabel: "绝对提升",
      deltaDetail: "个百分点",
      multiplierLabel: "相对原始 Luna",
      multiplierDetail: "严格通过率倍数",
      referenceEyebrow: "不同样本参考",
      referenceTitle: "官方 held-out 结果",
      notRanking: "不可横向排名",
      note: "参考值来自所附官方 held-out 对照；它们与本次 {cases}-case 冻结样本不是同一集合，因此只提供量级背景，不构成模型排名。",
    },
    horizon: {
      eyebrow: "本机存储 · 日常问答 · 项目验收",
      title: "从日常任务到复杂项目，如何安排工作？",
      lead: "先选择适合项目数据的模型，再根据任务规模使用即时对话或多角色协作。",
      breaks: [
        {
          id: "local-security",
          painTag: "支柱 01 · 本地数据安全",
          title: "工作区存在哪里，哪些内容会发给模型？",
          body: "本地运行时，项目文件和会话历史保存在你的电脑上。用 Ollama 或 LM Studio 在本机离线推理时，模型输入留在设备上。选择内网网关或云端服务商时，请求会发往对应服务器，可能包含代码片段、表格内容和工具输出。处理敏感文件前，请先确认模型地址和联网工具权限。",
          evidenceLabel: "安全边界",
          evidenceValue: "本地工作区 · 可选离线推理",
        },
        {
          id: "work-and-coding",
          painTag: "支柱 02 · 工作与编码双栖",
          title: "既能深潜代码仓修 Bug，也能直接交付活公式 Excel 与 PPT",
          body: "工程师用它跨文件检索、重构代码、跑测试套件、审查 Worktree Diff；产品、财务、运营与研究员用它读取本地杂乱数据，直接生成带原生动态重算公式的 Excel 工作簿、可编辑汇报 PPTX、Word 文档与出版级 PDF——不必在聊天框和五个软件之间来回复制粘贴。",
          evidenceLabel: "生产力范围",
          evidenceValue: "代码仓 · 网页应用 · 原生 Office / PDF",
        },
        {
          id: "short-and-long",
          painTag: "支柱 03 · 长短程任务皆宜",
          title: "用 Chat 处理日常问题，用 Mission 协调长期项目",
          body: "日常问题可在 Chat 中直接提问。跨模块重构、开发应用或撰写深度报告时，可在 Mission 中使用内置或已导入的专家团，中途补充要求，并安排独立验收。",
          evidenceLabel: "双模引擎",
          evidenceValue: "短程 Chat 秒回 ↔ 长程 Mission 独立验收",
        },
      ],
    },
    compose: {
      eyebrow: "组合",
      title: "专家团组合起来",
      lead: "最长的工作不是一支队伍干更久，而是几支各自负责一段。",
      caseLabel: "案例",
      paperCaseLabel: "另一个长 Mission",
      missionPromptLabel: "可直接交给 OpenCorvus 的 Mission",
      requirementsLabel: "原始 Mission 要求",
      inputLabel: "输入",
      outputsLabel: "最终必须交付",
      overviewLabel: "六项高层交付",
      workflowLabel: "完整执行工作流",
      tasksUnit: "个阶段",
      milestoneLabel: "本工作流交付",
      stageHeading: "阶段",
      squadHeading: "专家团",
      handoffHeading: "交出什么",
      squadsUnit: "支专家团",
      rolesUnit: "个具名角色",
      rolesHeading: "角色",
      scale: {
        summary: "展开工作流详情",
        openSummary: "收起工作流详情",
        hint: "把 6 项高层交付展开为 5 条工作流、18 个专家团阶段和逐层里程碑。",
        eyebrow: "任务规模 ×3",
        title: "完整任务的阶段与交付安排",
        lead: "从模型与数据证据开始，穿过 CUDA 训练、实时产品、研究发表，最后收敛到独立复现和 GitHub 发布。",
        stagesUnit: "个专家团阶段",
      },
      moreLabel: "其它组合",
      cta: "看组合是怎么跑的",
    },
  },

  root: {
    meta: {
      title: "OpenCorvus · A local workspace for coding and everyday work",
      description:
        "OpenCorvus stores files and chats locally. Run inference on-device with Ollama or LM Studio, or send prompts and context to your chosen cloud provider.",
    },
    hero: {
      eyebrow: "Local workspace · Your choice of model · MIT licensed",
      titleLines: ["One assistant for work and code,", "from quick fixes to long projects."],
      description:
        "Fix a bug, prepare a spreadsheet or coordinate a project. Your workspace files and session history are stored locally. Run Ollama or LM Studio on your machine to keep inference on-device. If you choose a cloud model, OpenCorvus sends prompts and relevant context to the provider you configure.",
      ctas: [
        { label: "Explore the workbench demo ↓", href: "#webui", variant: "secondary" },
        { label: "Quickstart", href: "/start/quickstart/", variant: "secondary" },
        { label: "GitHub", href: GITHUB, variant: "secondary" },
      ],
      download: {
        label: "Download",
        verb: "Download",
        detecting: "Detecting platform…",
        menuLabel: "Choose a platform",
        allPlatforms: "All platforms and formats",
        releaseNote: "Served from the GitHub Release",
      },
      stage: {
        tabLabel: "Short & Long Local Modes",
        briefBadge: "Local workspace · Chat ↔ Mission",
        missionTitle: "Snappy for 30-second tasks. Dependable for multi-hour projects.",
        statusBadge: "Workspace isolation",
        steps: [
          {
            squad: "1 · Quick Daily Tasks (Chat · Seconds to Minutes)",
            summary: "Fix a bug in a private repo, run tests, or turn a confidential local CSV into a formula-driven Excel sheet & deck in seconds",
            status: "Instant reply",
            tone: "done",
          },
          {
            squad: "2 · Choose where inference runs",
            summary: "Run a model offline on your machine, or send requests and relevant file excerpts to your chosen remote provider.",
            status: "Model choice",
            tone: "audit",
          },
          {
            squad: "3 · Long-Horizon Delivery (Mission · Hours)",
            summary: "Scale complex builds across durable SQLite state, steer mid-run without restarting, and gate completion with independent review",
            status: "Verified closure",
            tone: "done",
          },
        ],
        deliverablesLabel: "Coding and everyday office work from one local studio",
        deliverables: ["Private Repo Fixes & Tests", "Live-Formula Excel (.xlsx)", "Editable PPTX Decks", "Source-Pinned PDFs"],
        telemetry: ["100% MIT Auditable", "Offline & Intranet Ready", "Desktop / Web UI / CLI"],
      },
      metricsLabel: "Core workbench pillars",
      metrics: [
        {
          value: "Local storage",
          label: "Workspace files and sessions",
          detail: "Files live in your project folder and sessions in a local SQLite database. Your settings determine where model requests go.",
        },
        {
          value: "Work + Coding",
          label: "Codebases and Office files alike",
          detail: "Refactor repos and run tests—or generate recalculating Excel workbooks, editable PPTX slides, and PDFs",
        },
        {
          value: "Short & Long",
          label: "30-second chats to multi-hour runs",
          detail: "Zero-ceremony Chat for quick wins; durable Mission mode with independent verification when complexity grows",
        },
        {
          value: `${generatedPlatformFacts.modelProviders} Providers`,
          label: "Local and cloud models",
          detail: `${squads.total} Expert Squads in total, with ${squads.embeddedAlreadyAvailable} built in and ${squads.bundledMarketImportable} available to import from the Market.`,
        },
      ],
      terminalLabel: "Local workflow and CLI entrypoints",
      terminals: [
        {
          id: "serve",
          label: "Launch local Web UI",
          lines: [
            "$ cd /path/to/your/private-workspace",
            "$ opencorvus serve",
            "",
            "→ local workbench at http://127.0.0.1:7878/ui/",
          ],
        },
        {
          id: "source",
          label: "Build from source",
          lines: [
            `$ git clone ${GITHUB}`,
            "$ cd opencorvus && bun install",
            "$ bun run --cwd packages/opencorvus build",
            "$ bun packages/opencorvus/src/index.ts doctor",
          ],
        },
      ],
    },
    positioning: {
      eyebrow: "Market Landscape · One Trusted Local Workbench",
      title: "Why teams choose OpenCorvus for everyday work and engineering",
      lead: "Work from a local folder and choose a local or remote model for each project. Use the same workspace for everyday spreadsheets and long development projects.",
      columns: [
        {
          id: "cloud_agents",
          badge: "Cloud SaaS",
          title: "Cloud Work Agents",
          subtitle: "e.g. Manus / hosted cloud workspaces",
          rows: [
            { dimension: "Data privacy", value: "Remote workspaces process the code and spreadsheets you share on the provider’s servers" },
            { dimension: "Work + coding", value: "Produces standalone slides/pages, disconnected from local engineering repositories" },
            { dimension: "Short & long tasks", value: "Heavy container spin-up for quick tasks; opaque black-box loops on long runs" },
            { dimension: "Models & cost", value: "Burns proprietary SaaS credits with no local/intranet model option" },
          ],
        },
        {
          id: "copilots",
          badge: "Code-Only",
          title: "Coding CLIs & IDE Plugins",
          subtitle: "e.g. Claude Code / Cursor / Cline",
          rows: [
            { dimension: "Data privacy", value: "Edits local files, but often tied to a single vendor cloud subscription" },
            { dimension: "Work + coding", value: "Focused on code diffs—drops off on live-formula Excel, PPTX, and business reports" },
            { dimension: "Short & long tasks", value: "Fast for 5-minute edits; single self-grading loop drifts on multi-hour specs" },
            { dimension: "Models & cost", value: "Hard to route distinct models across planning, coding, and verification roles" },
          ],
        },
        {
          id: "frameworks",
          badge: "Bots & SDKs",
          title: "Personal Bots & Agent SDKs",
          subtitle: "e.g. OpenClaw / LangGraph",
          rows: [
            { dimension: "Data privacy", value: "Runs locally, though OS sandboxing and worktree boundaries require manual setup" },
            { dimension: "Work + coding", value: "Great for chat triggers or raw Python/TS APIs—no turnkey Office & code studio" },
            { dimension: "Short & long tasks", value: "Quick on simple commands; durable multi-hour recovery and review loops are DIY" },
            { dimension: "Models & cost", value: "Use your own keys and configure domain workflows yourself" },
          ],
        },
        {
          id: "opencorvus",
          badge: "Local · Short & Long",
          title: "OpenCorvus Workbench",
          subtitle: "MIT Open Source · Desktop, Web UI & CLI",
          highlighted: true,
          rows: [
            { dimension: "Data privacy", value: "Local files and session storage. Run inference offline or send context to your chosen provider." },
            { dimension: "Work + coding", value: "Code refactors & tests alongside live-formula XLSX, editable PPTX, DOCX & PDFs" },
            { dimension: "Short & long tasks", value: "Instant Chat for quick jobs; durable Mission + independent verification for big builds" },
            { dimension: "Models & cost", value: "Choose local or remote models per role. Cost depends on the model and usage" },
          ],
        },
      ],
    },
    benchmark: {
      eyebrow: "Measured result",
      title: "Mission raises the same Luna to {current}",
      lead: "{cases} AutomationBench cases scored by strict pass criteria: the unassisted model first, then the result after full OpenCorvus execution.",
      strictMetric: "Strict pass rate",
      baselineLabel: "Original GPT-5.6 Luna",
      baselineDetail: "Without OpenCorvus Mission orchestration",
      currentLabel: "OpenCorvus Mission Base",
      currentDetail: "Same Luna model · {cases} cases",
      trackLabel: "Strict pass rate rises from {baseline} to {current}",
      casesLabel: "Evaluated cases",
      casesDetail: "Current frozen sample",
      deltaLabel: "Absolute lift",
      deltaDetail: "percentage points",
      multiplierLabel: "Versus original Luna",
      multiplierDetail: "strict-pass multiple",
      referenceEyebrow: "Different-sample context",
      referenceTitle: "Official held-out results",
      notRanking: "Not a cross-sample rank",
      note: "Reference values come from the supplied official held-out comparison. They do not use the same sample as this {cases}-case frozen run, so they provide scale context only, not a model ranking.",
    },
    horizon: {
      eyebrow: "Local storage · Daily tasks · Project review",
      title: "How does the workspace handle quick tasks and longer projects?",
      lead: "Choose a model that fits your data requirements, then use Chat for quick questions or Mission for coordinated work.",
      breaks: [
        {
          id: "local-security",
          painTag: "Pillar 01 · Local Data Security",
          title: "Where are my files stored, and what does the model see?",
          body: "When you run OpenCorvus locally, project files and session history are stored on your computer. Offline inference with a local Ollama or LM Studio model keeps model inputs on-device. A remote gateway or cloud provider receives requests that may include code, spreadsheet excerpts and tool output. Check the model endpoint and network tool permissions before working with sensitive files.",
          evidenceLabel: "Security boundary",
          evidenceValue: "Local workspace · Optional offline inference",
        },
        {
          id: "work-and-coding",
          painTag: "Pillar 02 · Work & Coding Unified",
          title: "Debug a local repo at 10 AM—ship a live-formula Excel model & deck at 11 AM",
          body: "Engineers use OpenCorvus to search repos, refactor modules, run test suites, and inspect worktree diffs. Analysts, PMs, founders, and researchers use the exact same local workbench to turn messy CSVs and notes into native recalculating Excel workbooks (.xlsx), editable PowerPoint decks (.pptx), Word docs, and publication-grade PDFs—zero copy-paste between five apps.",
          evidenceLabel: "Output breadth",
          evidenceValue: "Codebases · Web apps · Live-formula Office & PDF",
        },
        {
          id: "short-and-long",
          painTag: "Pillar 03 · Short & Long Horizon",
          title: "Ask a quick question in Chat or coordinate a project in Mission",
          body: "Use Chat for everyday questions. For a cross-module refactor, a new app or a detailed report, use built-in or imported Expert Squads in Mission. You can add constraints during the project and request an independent review.",
          evidenceLabel: "Dual engine",
          evidenceValue: "Instant Chat ↔ Durable Mission + Independent QA",
        },
      ],
    },
    compose: {
      eyebrow: "Composition",
      title: "Squads, combined",
      lead: "The longest work is not one team working longer. It is several, each owning a stage.",
      caseLabel: "Case",
      paperCaseLabel: "Another long Mission",
      missionPromptLabel: "Mission to give OpenCorvus",
      requirementsLabel: "Original Mission requirements",
      inputLabel: "INPUT",
      outputsLabel: "Required final deliveries",
      overviewLabel: "Six high-level deliveries",
      workflowLabel: "Complete execution workflow",
      tasksUnit: "stages",
      milestoneLabel: "Workstream delivery",
      stageHeading: "Stage",
      squadHeading: "Squad",
      handoffHeading: "Hands on",
      squadsUnit: "squads",
      rolesUnit: "named roles",
      rolesHeading: "Roles",
      scale: {
        summary: "Explore the workflow details",
        openSummary: "Collapse the workflow details",
        hint: "Turn six high-level deliveries into five workstreams, eighteen squad-owned stages, and visible milestones.",
        eyebrow: "Workload ×3",
        title: "This is the complete Mission OpenCorvus has to coordinate",
        lead: "It starts with model and data evidence, crosses CUDA training, a live product, and research publication, then converges on independent reproduction and GitHub release.",
        stagesUnit: "squad-owned stages",
      },
      moreLabel: "Other combinations",
      cta: "How composition works",
    },
  },
}

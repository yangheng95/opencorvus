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
      title: "OpenCorvus · 本地数据安全的工作与编码助手（长短程任务皆宜）",
      description:
        "装在你自己电脑里的开源工作与编码助手：代码、财报与文档 100% 留在本机，支持本地离线模型与 80+ 家自有模型密钥。日常短任务秒回即办，数小时长程项目多角色协同闭环交付。",
    },
    hero: {
      eyebrow: "100% 本地数据安全 · 工作与编码一体 · MIT 开源",
      titleLines: ["本地安全的工作与编码助手", "短任务即办，长任务闭环。"],
      description:
        "私有代码库、敏感业务报表与对话记录全程留在你的电脑上，支持本地离线大模型与 80+ 家自有模型密钥。日常查改代码、清洗表格、写汇报秒级响应；遇到数小时复杂项目，同台无缝切入多专家团协同与独立验收。",
      ctas: [
        { label: "在线体验工作台 ↓", href: "#webui", variant: "secondary" },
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
        briefBadge: "数据不出本机 · Chat ↔ Mission 同台切换",
        missionTitle: "日常小事秒回不折腾，复杂大事把关不烂尾",
        statusBadge: "OS 级本地沙箱保护",
        steps: [
          {
            squad: "1 · 短程日常即办 (Chat · 秒级～分钟)",
            summary: "随手定位私有代码 Bug、跑单测，或把本地敏感 CSV 一键整理成带活公式的 Excel 与汇报页，零云端上传",
            status: "秒级响应",
            tone: "done",
          },
          {
            squad: "2 · 本地隐私沙箱与离线/多模型自由",
            summary: "OS 级写沙箱 + 隔离 Git Worktree 锁住目录边界；可直连 Ollama / 内网私有模型，或按角色混搭自有 API",
            status: "数据不出机",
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
          value: "数据不出本机",
          label: "本地存储与 OS 级沙箱",
          detail: "源码、财报、合同与会话记忆落盘本机 SQLite，隔离 Worktree 严防越界误改",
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
          value: "{providers} 家模型",
          label: "离线模型与云端密钥随心搭",
          detail: "原生支持 Ollama / vLLM / 内网网关及主流模型，内置 {squads} 支即用型专业专家团",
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
            "→ 本地安全工作台 http://127.0.0.1:7878/ui/",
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
      lead: "云端 Agent 要你上传内部文件，纯编程 CLI 处理不了日常办公表格与汇报，轻量小助理又扛不住数小时的大项目——OpenCorvus 把它们在本地安全底座上合二为一。",
      columns: [
        {
          id: "cloud_agents",
          badge: "云端 SaaS",
          title: "云端通用办公 Agent",
          subtitle: "代表：Manus / 云端托管工作台",
          rows: [
            { dimension: "本地数据安全", value: "内部代码与敏感业务表格必须上传第三方云端虚拟机" },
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
            { dimension: "模型与成本", value: "支持自带密钥，缺少开箱即用的百余支领域专家团工作流" },
          ],
        },
        {
          id: "opencorvus",
          badge: "本地安全 · 长短皆宜",
          title: "OpenCorvus 工作台",
          subtitle: "MIT 开源 · 桌面端 / Web UI / CLI 一体",
          highlighted: true,
          rows: [
            { dimension: "本地数据安全", value: "文件与记忆 100% 留本机，OS 写沙箱 + 隔离 Worktree + 离线模型直连" },
            { dimension: "工作 + 编码覆盖", value: "代码重构调试与活公式 Excel、PPTX、Word、溯源 PDF 同台直出" },
            { dimension: "短长程任务适配", value: "Chat 短任务秒回即办；Mission 长任务断点续跑 + 独立子 Agent 验收" },
            { dimension: "模型与成本", value: "80+ 服务商与本地模型按角色自由混搭，94.8% 缓存命中显著省费" },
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
      eyebrow: "三大底座能力 · 隐私守得住、平时用得顺、硬仗顶得上",
      title: "为什么一个本地助手能同时做好日常快活与复杂长工程？",
      lead: "把数据主权留给本机，把轻快交互留给日常问答，把严谨分工与独立验收留给重型任务。",
      breaks: [
        {
          id: "local-security",
          painTag: "支柱 01 · 本地数据安全",
          title: "核心代码与敏感业务表，绝不离开你的电脑",
          body: "不必为了用 AI 而把未公开源码、财务明细、客户清单或合同传上第三方云端。OpenCorvus 所有工作区读写与历史账本均落盘本机，由 OS 级写沙箱和隔离 Git Worktree 锁住目录权限；支持完全离线的本地模型（Ollama / vLLM）或企业私有网关，MIT 开源代码随时可审计。",
          evidenceLabel: "安全边界",
          evidenceValue: "本机落盘 · OS 沙箱 · 支持完全离线",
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
          title: "一分钟小事打开即办，几小时大活不丢约束不烂尾",
          body: "日常短任务在 Chat 模式下零负担流式秒回；当任务演变为跨模块重构、从零做应用或深度报告时，同台无缝切入 Mission 与百余支专家团——目标红线固定在静态前缀防遗忘、中途可随时插话改需求（Steer），并由独立验收子 Agent 替你挑刺把关。",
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
      title: "OpenCorvus · Local, data-safe work & coding assistant for quick tasks and deep runs",
      description:
        "An open-source, local-first work and coding assistant: keep code, spreadsheets, and docs 100% on your machine with offline models or 80+ BYOK providers. Instant for daily tasks, reliable for multi-hour missions.",
    },
    hero: {
      eyebrow: "100% Local Data Security · Work & Coding in One · MIT Open Source",
      titleLines: ["Your local, data-safe assistant", "for daily work, code, and deep runs."],
      description:
        "Keep proprietary repositories, sensitive spreadsheets, and conversation memory 100% on your machine—with local offline models or 80+ BYOK providers. Handle quick code fixes, live-formula Excel sheets, and docs in seconds, or scale up seamlessly to multi-hour missions with independent verification.",
      ctas: [
        { label: "Try Workbench in Browser ↓", href: "#webui", variant: "secondary" },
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
        briefBadge: "Zero Cloud Upload · Chat ↔ Mission",
        missionTitle: "Snappy for 30-second tasks. Dependable for multi-hour projects.",
        statusBadge: "Local OS Sandbox",
        steps: [
          {
            squad: "1 · Quick Daily Tasks (Chat · Seconds to Minutes)",
            summary: "Fix a bug in a private repo, run tests, or turn a confidential local CSV into a formula-driven Excel sheet & deck in seconds",
            status: "Instant reply",
            tone: "done",
          },
          {
            squad: "2 · Local Data Security & Offline / BYOK Models",
            summary: "OS workspace sandbox + isolated Git worktrees keep edits bounded; run Ollama / intranet models or mix 80+ providers",
            status: "100% on-device",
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
          value: "100% Local Data",
          label: "OS sandbox & on-device storage",
          detail: "Code, financial sheets, contracts, and chat history stay on your disk inside isolated Git worktrees",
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
          value: "{providers} Providers",
          label: "Local offline or BYOK freedom",
          detail: "Run Ollama, vLLM, private enterprise gateways, or cloud keys across {squads} ready-to-use Expert Squads",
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
            "→ local data-safe workbench at http://127.0.0.1:7878/ui/",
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
      lead: "Cloud agents ask you to upload sensitive files, coding CLIs stop short of spreadsheets and decks, and lightweight personal bots break on multi-hour deliverables—OpenCorvus unifies all three locally.",
      columns: [
        {
          id: "cloud_agents",
          badge: "Cloud SaaS",
          title: "Cloud Work Agents",
          subtitle: "e.g. Manus / hosted cloud workspaces",
          rows: [
            { dimension: "Data privacy", value: "Private repos and internal spreadsheets must be uploaded to third-party cloud VMs" },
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
            { dimension: "Models & cost", value: "BYOK friendly, without 120+ packaged domain Expert Squads ready out of the box" },
          ],
        },
        {
          id: "opencorvus",
          badge: "Local · Short & Long",
          title: "OpenCorvus Workbench",
          subtitle: "MIT Open Source · Desktop, Web UI & CLI",
          highlighted: true,
          rows: [
            { dimension: "Data privacy", value: "100% on-device files & SQLite, OS write sandbox, Git worktrees & offline models" },
            { dimension: "Work + coding", value: "Code refactors & tests alongside live-formula XLSX, editable PPTX, DOCX & PDFs" },
            { dimension: "Short & long tasks", value: "Instant Chat for quick jobs; durable Mission + independent verification for big builds" },
            { dimension: "Models & cost", value: "Mix 80+ providers or local Ollama/vLLM models with 94.8% prompt-cache efficiency" },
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
      eyebrow: "Core Foundations · Private by Default, Fast Every Day, Reliable at Scale",
      title: "Built so you never trade local privacy for productivity—on 30-second tasks or 6-hour runs",
      lead: "Keep sensitive work on your own hardware, move fast on everyday questions, and lean on structured verification when projects grow complex.",
      breaks: [
        {
          id: "local-security",
          painTag: "Pillar 01 · Local Data Security",
          title: "Your private repositories and internal sheets never leave your machine",
          body: "Never upload unreleased source code, financial ledgers, customer exports, or contracts to a third-party SaaS cloud just to get AI help. OpenCorvus stores every workspace edit and session event locally in SQLite, enforces OS-level write sandboxes and isolated Git worktrees, and runs seamlessly with offline local models (Ollama / vLLM), private intranet gateways, or your own API keys.",
          evidenceLabel: "Security boundary",
          evidenceValue: "On-device SQLite · OS sandbox · Offline-capable",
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
          title: "Lightweight for 1-minute errands. Self-verifying for multi-hour projects.",
          body: "Quick daily tasks stream immediately in Chat mode with zero overhead. When a task expands into a full app build, cross-module refactor, or deep report, switch in-place to Mission mode and 120+ Expert Squads—pinning constraints against context drift, steering mid-run without restarting, and letting independent verifier subagents catch defects before delivery.",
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

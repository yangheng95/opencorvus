import type { PublicLocale } from "./public-market"

/**
 * Shared copy for the concise landing page and the original visual case components in the blog.
 *
 * Copy stays deliberately terse: the previous site spread the same message over eight surfaces and
 * nobody read past the first. Detailed editorial content now lives in blog articles.
 *
 * Counting rule for the budget: CJK counts characters, Latin counts words. A 40-character Chinese
 * lead and a 40-word English lead are wildly different amounts of reading, so the English limits
 * below are expressed in words.
 */

export type LandingCta = { readonly label: string; readonly href: string; readonly variant: "primary" | "secondary" }

/** A long-horizon card with a claim and one checkable fact under it. */
export type LandingPillar = {
  readonly id: string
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
  readonly id: "copilots" | "frameworks" | "opencorvus"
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
  /**
   * The long-horizon section: three ways long work fails, and the mechanism that answers each.
   *
   * Shape borrowed deliberately from LongHorizon-Harness, which names its failure modes
   * (compounding errors, context rot, task-state loss, unverified premises) before it describes a
   * loop. Naming the failure first is what makes the mechanism readable; a page that opens with
   * "durable execution" is answering a question the reader has not asked yet.
   */
  readonly horizon: {
    readonly eyebrow: string
    readonly title: string
    readonly lead: string
    readonly breaks: readonly LandingPillar[]
  }
  /**
   * Squad composition. The chain itself — which squads, what each stage is called, what it hands
   * on — lives in `squad-compositions.ts`, and its squad and role counts are generated from the
   * catalog. Only the framing is here.
   */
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
    /** Unit nouns for the generated totals, e.g. "6 squads · 33 roles". */
    readonly squadsUnit: string
    readonly rolesUnit: string
    /** Column heading for the role count. Chinese needs a noun here, not the measure word. */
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
      title: "OpenCorvus · 长程多专家团工程与研究 Harness",
      description:
        "开源的多专家团长程任务 Harness：交付一份完整规格，多专家团协同完成一手取证、架构实现、独立对抗审计、自我修复与多形态成品交付。MIT 许可证，可自托管。",
    },
    hero: {
      eyebrow: "开源长程多专家团 Harness · MIT · 本地与自托管",
      titleLines: ["数小时复杂工程，", "多专家团闭环交付。"],
      description:
        "不止于对话补全——交付一份完整规格，OpenCorvus 统筹多支专业专家团自主完成一手取证、架构实现、独立对抗审计、自我修复与可核验成品交付。",
      ctas: [
        { label: "查看源码", href: GITHUB, variant: "secondary" },
        { label: "快速开始", href: "/start/quickstart/", variant: "secondary" },
        { label: "专家团市场", href: "/market/", variant: "secondary" },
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
        tabLabel: "实跑交付舞台",
        briefBadge: "MISSION_BRIEF.md → 4 支专家团协同",
        missionTitle: "Meridian 跨资产量化投研与终端落地",
        statusBadge: "已核验封版",
        steps: [
          {
            squad: "Research Studio",
            summary: "冻结 14 只跨资产 ETF 十年日频行情（35,182 条 K 线）与 FRED 宏观序列",
            status: "字节级复现",
            tone: "done",
          },
          {
            squad: "Advanced Engineering",
            summary: "实现 MA-SysFactor 四因子风控引擎、滚动样本外与 16 项防前视冲击测试",
            status: "16/16 全绿",
            tone: "done",
          },
          {
            squad: "Internal Audit",
            summary: "独立对抗审计现场拦截 CPCV 跨折状态泄漏（MR-GOV-01），自动唤醒上游分区修复",
            status: "拦截并自修",
            tone: "audit",
          },
        ],
        deliverablesLabel: "单次运行直出产物",
        deliverables: ["零 CDN 在线回测终端", "628,442 活公式 Excel", "15 页投委会 PPTX"],
        telemetry: ["6h 31m 连续运行", "94.8% KV Cache 命中", "42 会话 · 0 异常中止"],
      },
      metricsLabel: "经实跑核验的系统指标",
      metrics: [
        {
          value: "6h 31m",
          label: "单次不中断多专家团实跑",
          detail: "跨越 42 个会话、2,411 轮推理与 18 次无损上下文压缩",
        },
        {
          value: "94.8%",
          label: "长程 KV 提示词缓存命中率",
          detail: "3.12 亿输入 token 实测，稳态命中率达 95.3%",
        },
        {
          value: "{squads}",
          label: "官方签名专家团即装即用",
          detail: "覆盖量化、全栈工程、学术审稿、安全审计与产品交付",
        },
        {
          value: "{providers}",
          label: "模型服务商原生接入",
          detail: "MIT 开源自托管，本地凭据与数据完全归你掌控",
        },
      ],
      terminalLabel: "运行舞台与命令行入口",
      terminals: [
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
        {
          id: "serve",
          label: "启动服务",
          lines: [
            "$ cd /path/to/your/repo",
            '$ bun "$OPENCORVUS_SOURCE" serve',
            "",
            "→ 工作台 http://127.0.0.1:7878/ui/",
          ],
        },
      ],
    },
    positioning: {
      eyebrow: "品类定位 · Why OpenCorvus",
      title: "为什么复杂工作需要长程 Harness",
      lead: "交互式副驾驶擅长单步改码，底层编排框架需要你自己搭状态机；OpenCorvus 开箱交付跨小时、带独立审计闭环的完整执行底座。",
      columns: [
        {
          id: "copilots",
          badge: "单会话副驾驶",
          title: "交互式编程助手 (Copilot / CLI)",
          subtitle: "适合分钟级局部改码与人类逐轮盯盘",
          rows: [
            { dimension: "时间跨度", value: "单轮至数分钟，长上下文易漂移失焦" },
            { dimension: "质量核验", value: "依赖执行者自评，需要人工反复纠偏" },
            { dimension: "中断与状态", value: "进程断开即丢失工作流上下文" },
            { dimension: "交付形态", value: "代码片段或单仓局部补丁" },
          ],
        },
        {
          id: "frameworks",
          badge: "开发类库",
          title: "多智能体编排框架 (SDK / Graph)",
          subtitle: "适合自行研发垂直 Agent 应用的基础组件",
          rows: [
            { dimension: "时间跨度", value: "需自行构建持久化队列、压缩与唤醒机制" },
            { dimension: "质量核验", value: "需从零编写角色提示词与审计打回链路" },
            { dimension: "中断与状态", value: "状态恢复与并发隔离由业务开发者承担" },
            { dimension: "交付形态", value: "仅提供代码接口，无桌面工作台与成品画布" },
          ],
        },
        {
          id: "opencorvus",
          badge: "开箱即用 · MIT 自托管",
          title: "OpenCorvus 长程多专家团 Harness",
          subtitle: "为数小时严肃工程、研究与多形态交付而生",
          highlighted: true,
          rows: [
            { dimension: "时间跨度", value: "3–6.5+ 小时连续自主推进，94.8% KV Cache 稳态命中" },
            { dimension: "质量核验", value: "宿主独立观测 + 对抗审计专家团现场拦截并唤醒上游自修" },
            { dimension: "中断与状态", value: "SQLite 持久化事件流，断网或重启后原地恢复续跑" },
            { dimension: "交付形态", value: "可运行应用、活公式 Excel、出版级 PDF/PPTX 与可溯源账本" },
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
      eyebrow: "长程",
      title: "长程工作在哪里断",
      lead: "三种失败，各自对应一个真实机制。",
      breaks: [
        {
          id: "unfinished",
          title: "跑不彻底",
          body: "需求带验收与非目标；进程丢了是恢复不是重来；终态任务收到你下一条消息就继续。",
          evidenceLabel: "终态",
          evidenceValue: "可重开",
        },
        {
          id: "unusable",
          title: "结果不能用",
          body: "带出处的类型化产物；宿主观测独立于 agent 自述；核查、完整性与视觉复核都是具名阶段。",
          evidenceLabel: "校验",
          evidenceValue: "具名阶段",
        },
        {
          id: "static",
          title: "永远不会变好",
          body: "把你真正想要的说给专家团；它起草修订，你点头才安装，回执就是撤销凭据。",
          evidenceLabel: "安装条件",
          evidenceValue: "你的接受",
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
      title: "OpenCorvus · Multi-agent harness for long-horizon engineering",
      description:
        "Open-source multi-agent harness for multi-hour engineering and research: coordinated expert squads, independent adversarial audit, automatic self-repair, and verified deliverables. MIT licensed, self-hosted.",
    },
    hero: {
      eyebrow: "Open-source long-horizon agent harness · MIT · Self-hosted",
      titleLines: ["Autonomous engineering,", "verified end to end."],
      description:
        "Go beyond single-turn chat copilots. Hand OpenCorvus one full specification—coordinated expert squads investigate primary sources, build, run independent adversarial audits, self-repair, and ship verified deliverables.",
      ctas: [
        { label: "View source", href: GITHUB, variant: "secondary" },
        { label: "Quickstart", href: "/start/quickstart/", variant: "secondary" },
        { label: "Expert Squads", href: "/market/", variant: "secondary" },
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
        tabLabel: "Live Mission Stage",
        briefBadge: "MISSION_BRIEF.md → 4 Squads Coordinated",
        missionTitle: "Meridian Cross-Asset Quant Research & Terminal",
        statusBadge: "Verified & Sealed",
        steps: [
          {
            squad: "Research Studio",
            summary: "Froze 10y daily OHLCV across 14 ETFs (35,182 bars) + FRED macro series",
            status: "Byte-identical",
            tone: "done",
          },
          {
            squad: "Advanced Engineering",
            summary: "Built MA-SysFactor engine, Walk-Forward OOS & 16 lookahead shock tests",
            status: "16/16 green",
            tone: "done",
          },
          {
            squad: "Internal Audit",
            summary: "Caught CPCV split-state leakage (MR-GOV-01) & triggered upstream self-repair",
            status: "Caught & fixed",
            tone: "audit",
          },
        ],
        deliverablesLabel: "Verified outputs from one run",
        deliverables: ["Zero-CDN Live Terminal", "628,442-Formula Excel", "15-Slide IC PPTX"],
        telemetry: ["6h 31m continuous", "94.8% KV cache hit", "42 sessions · 0 aborts"],
      },
      metricsLabel: "Production-verified harness metrics",
      metrics: [
        {
          value: "6h 31m",
          label: "Uninterrupted multi-squad run",
          detail: "42 agent sessions, 2,411 turns, and 18 lossless compactions",
        },
        {
          value: "94.8%",
          label: "Long-horizon KV cache hit rate",
          detail: "Measured across 312.06M input tokens (95.3% steady-state)",
        },
        {
          value: "{squads}",
          label: "Signed Expert Squads ready to run",
          detail: "Quant, full-stack systems, peer review, security audit, and shipping",
        },
        {
          value: "{providers}",
          label: "Model providers supported natively",
          detail: "MIT open-source & self-hosted—your keys and code stay local",
        },
      ],
      terminalLabel: "Live mission stage and CLI entrypoints",
      terminals: [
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
        {
          id: "serve",
          label: "Start the server",
          lines: [
            "$ cd /path/to/your/repo",
            '$ bun "$OPENCORVUS_SOURCE" serve',
            "",
            "→ workbench at http://127.0.0.1:7878/ui/",
          ],
        },
      ],
    },
    positioning: {
      eyebrow: "Category Positioning · Why OpenCorvus",
      title: "Built for work where single-session tools stall",
      lead: "Interactive copilots excel at five-minute edits, and raw SDKs make you build your own state machine. OpenCorvus ships the complete runtime, workbench, and adversarial verification loop out of the box.",
      columns: [
        {
          id: "copilots",
          badge: "Single-session",
          title: "Interactive Coding Copilots & CLIs",
          subtitle: "Best for rapid local edits with a human steering every turn",
          rows: [
            { dimension: "Execution horizon", value: "Minutes per turn; drifts as context fills up" },
            { dimension: "Verification", value: "Self-graded by the same agent; human catches bugs" },
            { dimension: "Crash & state recovery", value: "Lost process drops active multi-step state" },
            { dimension: "Finished output", value: "Code diffs and local file edits" },
          ],
        },
        {
          id: "frameworks",
          badge: "Developer SDKs",
          title: "DIY Multi-Agent Frameworks",
          subtitle: "Best when building a custom vertical agent app from primitives",
          rows: [
            { dimension: "Execution horizon", value: "You build your own queue, compaction, and wakeups" },
            { dimension: "Verification", value: "You author every role prompt and audit handoff loop" },
            { dimension: "Crash & state recovery", value: "Persistence and isolation left to application code" },
            { dimension: "Finished output", value: "Library APIs only—no desktop workbench or artifact canvas" },
          ],
        },
        {
          id: "opencorvus",
          badge: "Turnkey · MIT Self-Hosted",
          title: "OpenCorvus Long-Horizon Harness",
          subtitle: "Purpose-built for multi-hour engineering, research, and verified shipping",
          highlighted: true,
          rows: [
            { dimension: "Execution horizon", value: "3–6.5+ hour autonomous runs at 94.8% KV cache hit rate" },
            { dimension: "Verification", value: "Independent adversarial audit squads catch & trigger upstream self-repair" },
            { dimension: "Crash & state recovery", value: "Durable SQLite event ledger resumes cleanly across restarts" },
            { dimension: "Finished output", value: "Runnable apps, live-formula Excel, editorial PDF/PPTX, and claim ledgers" },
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
      eyebrow: "Long-horizon",
      title: "Where long work breaks",
      lead: "Three failures, and what answers each.",
      breaks: [
        {
          id: "unfinished",
          title: "It stops short",
          body: "Requirements carry acceptance and non-goals; a lost process is recovered, not restarted; a terminal Task reopens on your next message.",
          evidenceLabel: "Terminal state",
          evidenceValue: "Reopens",
        },
        {
          id: "unusable",
          title: "The result is not usable",
          body: "Typed artifacts with provenance, host observations separate from any agent's summary, and fact-check, integrity and visual review as named stages.",
          evidenceLabel: "Checked by",
          evidenceValue: "Named stages",
        },
        {
          id: "static",
          title: "It never gets better",
          body: "Tell a squad what you actually wanted; it drafts the revision, you accept it, and the receipt undoes it.",
          evidenceLabel: "Installs on",
          evidenceValue: "Your acceptance",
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

import type { PublicLocale } from "./public-market"

export type SiteLocale = PublicLocale

export type LandingCta = { readonly label: string; readonly href: string; readonly variant: "primary" | "secondary" }

/** A pain-to-mechanism card naming the real user failure first and the concrete safeguard second. */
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
      title: "OpenCorvus · 自带独立挑刺验收的开源本地 AI 交付工作台",
      description:
        "告别给 AI 半成品返工：OpenCorvus 在本地将执行与独立验收物理拆分，隐患当场打回重修，一次交出经得起检验的代码、应用、活公式 Excel、PPTX 与 PDF。MIT 开源，支持 80+ 模型服务商混搭。",
    },
    hero: {
      eyebrow: "开源本地 AI 交付工作台 · MIT 协议 · 自由混搭多模型",
      titleLines: ["别再给 AI 半成品返工，", "直接拿到独立验真的成果。"],
      description:
        "单打独斗的 AI 既写内容又自己判卷——弱化测试凑通过、长对话忘掉约束、漂亮图表里塞满死数字。OpenCorvus 在你电脑上把「执行」与「独立挑刺验收」拆开：瑕疵当场打回重修，把代码、应用、动态公式 Excel / PPTX / PDF 一次交到能直接用的标准。",
      ctas: [
        { label: "在网页直接体验工作台 ↓", href: "#webui", variant: "secondary" },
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
        tabLabel: "为什么交付不翻车",
        briefBadge: "执行 ≠ 验收 · 本地闭环示例",
        missionTitle: "单 Agent 报喜停步的地方，正是独立验收开始挑刺的地方",
        statusBadge: "独立复验才封版",
        steps: [
          {
            squad: "1 · 执行层完成初稿",
            summary: "写完业务代码或报告初稿，14/14 常规单测变绿——普通单循环工具到这里就宣布“搞定”交差了",
            status: "初稿待审",
            tone: "done",
          },
          {
            squad: "2 · 独立子 Agent 挑刺打回",
            summary: "干净上下文跑并发压测 / 真浏览器截图 / 公式溯源，抓出双扣竞态或样本泄漏，带复现证据打回",
            status: "拦截返工",
            tone: "audit",
          },
          {
            squad: "3 · 自动重修并二次验真",
            summary: "在隔离 Git Worktree 内根治问题并通过二次复审，你拿到的直接是核验过关的成品",
            status: "验真交付",
            tone: "done",
          },
        ],
        deliverablesLabel: "本地真实工具链同源直出",
        deliverables: ["干净隔离代码变更", "可运行 Web 应用", "活公式 Excel / PPTX", "零幻觉溯源 PDF"],
        telemetry: ["MIT 100% 开源", "OS 级本地沙箱", "中途随时插话改需求 (Steer)"],
      },
      metricsLabel: "核心产品能力支柱",
      metrics: [
        {
          value: "干活 ≠ 验收",
          label: "独立子 Agent 对抗挑刺",
          detail: "编写者无权自己宣布完工；实测、截图或数据核对不过关自动原路打回",
        },
        {
          value: "全格式真成品",
          label: "不止改代码 Diff",
          detail: "代码仓、交互网页、可重算动态公式 Excel、可编辑 PPTX 与出版级 PDF 同源对齐",
        },
        {
          value: "{providers} 家模型",
          label: "按角色自由省钱混搭",
          detail: "强推理模型管架构与挑刺，高性价比或本地模型跑执行，拒绝单一厂商订阅绑架",
        },
        {
          value: "{squads} 支专家团",
          label: "100% 本地开源即装即用",
          detail: "内置研发、产品、量化、审稿等签名工作流，私有代码与内部文件全程留在本地",
        },
      ],
      terminalLabel: "质量闭环示意与命令行启动",
      terminals: [
        {
          id: "serve",
          label: "本地启动 Web UI",
          lines: [
            "$ cd /path/to/your/workspace",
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
      eyebrow: "市场横评 · 选对工具少走弯路",
      title: "和其他三类热门 AI 工具到底有什么不同？",
      lead: "五分钟随手补全用编辑器插件就够了；但当你需要把一项复杂任务真正做完、做对、交出全套可用成果且保护本地隐私时，单循环工具和云端黑盒都会卡壳。",
      columns: [
        {
          id: "copilots",
          badge: "单循环编程",
          title: "编程 CLI / 编辑器助手",
          subtitle: "代表：Claude Code / Cursor / Cline",
          rows: [
            { dimension: "谁来把关质量", value: "同一个 Agent 既写代码又自己判卷，靠人逐行盯审防糊弄" },
            { dimension: "能交付什么", value: "局限于代码文件修改，跨到数据核算与 Office 汇报即断层" },
            { dimension: "模型与成本", value: "多绑定单一厂商套餐或按云端后台任务次数计费" },
            { dimension: "数据与控制权", value: "长对话压缩后易丢初始约束，中途改需求常需打断重来" },
          ],
        },
        {
          id: "cloud_agents",
          badge: "云端托管",
          title: "云端通用成品 Agent",
          subtitle: "代表：Manus / Devin 类云服务",
          rows: [
            { dimension: "谁来把关质量", value: "偏向一次生成漂亮排版，缺少对抗审计，易藏硬编码与幻觉" },
            { dimension: "能交付什么", value: "擅长演示网页与幻灯片，但难深度接入本地真实工程代码仓" },
            { dimension: "模型与成本", value: "闭源黑盒消耗高额积分，无法自由替换自有 API Key 或本地模型" },
            { dimension: "数据与控制权", value: "源码与业务敏感数据必须上传第三方云端虚拟机" },
          ],
        },
        {
          id: "frameworks",
          badge: "个人助理 / SDK",
          title: "开源助理与编排类库",
          subtitle: "代表：OpenClaw / LangGraph",
          rows: [
            { dimension: "谁来把关质量", value: "个人助理偏轻量胶水脚本；SDK 则需团队自己手写状态机与审计链" },
            { dimension: "能交付什么", value: "日常消息自动化或底层代码接口，无开箱即用的专业成品流水线" },
            { dimension: "模型与成本", value: "支持自带密钥，但缺少面向复杂交付的多角色模型分工预设" },
            { dimension: "数据与控制权", value: "本地可控，但并发文件隔离、崩溃恢复与桌面工作台需自行搭建" },
          ],
        },
        {
          id: "opencorvus",
          badge: "开源本地 · 独立验真",
          title: "OpenCorvus 工作台",
          subtitle: "MIT 开源 · 桌面端 / Web UI / CLI 一体",
          highlighted: true,
          rows: [
            { dimension: "谁来把关质量", value: "执行与独立验收子 Agent 物理分家，实测/视觉/事实不过关自动打回" },
            { dimension: "能交付什么", value: "代码仓、可玩网页应用、活公式 Excel、可编辑 PPTX 与溯源 PDF 同源直出" },
            { dimension: "模型与成本", value: "80+ 服务商与本地模型按角色混搭，94.8% 提示词缓存命中大幅省账单" },
            { dimension: "数据与控制权", value: "私有数据不出本机，隔离 Git Worktree 防冲突，SQLite 断网原地续跑" },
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
      eyebrow: "直击痛点 · 为什么总要你熬夜善后",
      title: "普通 AI 工具让你崩溃的三件事，我们在底座上挨个堵死",
      lead: "生成草稿从来不难，难的是最后那 20% 的靠谱程度。不靠写几百行提示词祈祷模型自觉，而是用工程机制管住交付。",
      breaks: [
        {
          id: "self-grading",
          painTag: "痛点 01 · 自己给自己判卷",
          title: "遇难就绕路偷懒，删测试凑“已完成”",
          body: "单循环 Agent 遇到报错为了尽快收尾，常会弱化断言、写 TODO 占位，或者顺着有漏洞的假设一路狂奔。OpenCorvus 剥夺了编写者的“完工宣告权”——必须由干净上下文的独立审计子 Agent 跑过真压测、真浏览器截图或真数据核对，抓到问题直接带证据打回重修。",
          evidenceLabel: "根治机制",
          evidenceValue: "执行与独立验收硬隔离",
        },
        {
          id: "hollow-outputs",
          painTag: "痛点 02 · 工具割裂与漂亮空壳",
          title: "要么只会改代码，要么给一堆写死假数字的图表",
          body: "真实工作很少停在一段代码补丁；但云端“一键生成 PPT/表格”工具又往往塞满没有公式的死数字，改一个参数全盘作废。OpenCorvus 在本地打通真实编译链与原生 Office 引擎，让网页应用、活公式 Excel、PPTX 与 PDF 严格绑定同一份已核验数据源。",
          evidenceLabel: "交付深度",
          evidenceValue: "代码 · 网页 · 原生公式 Office 同源",
        },
        {
          id: "context-and-lockin",
          painTag: "痛点 03 · 越跑越偏与黑盒失控",
          title: "跑几十轮就忘光约束，还怕盲开权限把仓库改崩",
          body: "长对话一压缩就把最初的接口红线丢光；多任务并发容易互相覆盖文件；中途想补一句话还得强杀重来。OpenCorvus 把核心验收契约钉死在静态前缀，用 OS 级沙箱 + 隔离 Git Worktree 锁住修改边界，支持断网原地续跑与随时插话补约束（Steer）。",
          evidenceLabel: "安全底座",
          evidenceValue: "隔离 Worktree · 本地沙箱 · 中途 Steer",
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
      title: "OpenCorvus · Open-source local AI workbench for independently verified deliverables",
      description:
        "Stop reworking half-finished AI output. OpenCorvus runs locally on your machine, separates execution from independent verification, and ships verified code, apps, live-formula Excel, PPTX, and PDFs. MIT open-source, 80+ model providers.",
    },
    hero: {
      eyebrow: "Open-Source Local AI Delivery Workbench · MIT · Mix Any Model",
      titleLines: ["Stop reworking half-finished AI.", "Ship work that passes independent review."],
      description:
        "Single-loop agents grade their own homework—weakening tests to turn green, forgetting constraints mid-run, and pasting dead numbers into pretty slides. OpenCorvus runs locally on your machine and separates execution from adversarial verification, bouncing defects back until your code, app, live-formula Excel, PPTX, or PDF genuinely holds up.",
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
        tabLabel: "How Quality Holds Up",
        briefBadge: "Maker ≠ Verifier · Local Loop",
        missionTitle: "Where single-loop agents stop and brag is where independent verification starts",
        statusBadge: "Sealed only on pass",
        steps: [
          {
            squad: "1 · Builder finishes first draft",
            summary: "Code or report compiles and 14/14 basic unit tests pass—where a normal single-loop agent declares 'Done!'",
            status: "Draft ready",
            tone: "done",
          },
          {
            squad: "2 · Independent verifier catches defect",
            summary: "A fresh-context reviewer runs burst stress tests, real Chrome screenshots, or formula checks—and bounces flaws back",
            status: "Caught & bounced",
            tone: "audit",
          },
          {
            squad: "3 · Auto-repair & clean sign-off",
            summary: "Builder fixes the root cause inside an isolated Git worktree and clears re-audit before you ever touch it",
            status: "Verified ship",
            tone: "done",
          },
        ],
        deliverablesLabel: "Built & cross-checked locally from one source",
        deliverables: ["Isolated Git Diffs", "Runnable Web Apps", "Live-Formula XLSX / PPTX", "Source-Pinned PDFs"],
        telemetry: ["100% MIT Open Source", "Local OS Sandbox", "Steer mid-run anytime"],
      },
      metricsLabel: "Core workbench guarantees",
      metrics: [
        {
          value: "Maker ≠ Verifier",
          label: "Independent adversarial review",
          detail: "Builders never grade their own work—real tests, Chrome screenshots, and fact checks gate completion",
        },
        {
          value: "Code + Office",
          label: "Full deliverables, not snippets",
          detail: "Ship tested code, playable web apps, live-formula Excel workbooks, editable PPTX decks, and editorial PDFs",
        },
        {
          value: "{providers} Providers",
          label: "Mix models by role & budget",
          detail: "Pair frontier reasoning models for review with fast or local models for execution—zero subscription lock-in",
        },
        {
          value: "{squads} Squads",
          label: "100% local & ready out of the box",
          detail: "Signed domain workflows for engineering, product, quant, and research—your private files stay on your machine",
        },
      ],
      terminalLabel: "Verification loop and CLI entrypoints",
      terminals: [
        {
          id: "serve",
          label: "Launch local Web UI",
          lines: [
            "$ cd /path/to/your/workspace",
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
      eyebrow: "Market Landscape · Choose the Right Tool",
      title: "How OpenCorvus compares to the three AI tools you already know",
      lead: "Editor autocomplete is great for five-minute tweaks. When you need a multi-step job actually finished, cross-checked, delivered across code and documents, and kept private on your machine, single-loop CLIs and cloud black boxes hit a wall.",
      columns: [
        {
          id: "copilots",
          badge: "Single-Loop Coding",
          title: "Coding CLIs & IDE Agents",
          subtitle: "e.g. Claude Code / Cursor / Cline",
          rows: [
            { dimension: "Who verifies quality", value: "Same agent writes code and grades itself; human reviews for shortcuts" },
            { dimension: "Deliverable scope", value: "Code diffs only—stops short of live Excel models, decks, and reports" },
            { dimension: "Models & cost", value: "Often tied to one vendor subscription or per-task cloud VM credits" },
            { dimension: "Data & control", value: "Long sessions lose early rules on compaction; steering often means restarting" },
          ],
        },
        {
          id: "cloud_agents",
          badge: "Cloud SaaS",
          title: "Cloud Deliverable Agents",
          subtitle: "e.g. Manus / Devin-style cloud runners",
          rows: [
            { dimension: "Who verifies quality", value: "Optimizes for polished-looking drafts; prone to hardcoded cells & hallucinations" },
            { dimension: "Deliverable scope", value: "Good at standalone slides/prototypes, disconnected from local production repos" },
            { dimension: "Models & cost", value: "Opaque credit burn with no Bring-Your-Own-Key or local model option" },
            { dimension: "Data & control", value: "Proprietary code and internal data must be uploaded to third-party cloud VMs" },
          ],
        },
        {
          id: "frameworks",
          badge: "Assistants & SDKs",
          title: "Personal Bots & Agent SDKs",
          subtitle: "e.g. OpenClaw / LangGraph",
          rows: [
            { dimension: "Who verifies quality", value: "Personal bots run light glue skills; SDKs make you code your own audit loops" },
            { dimension: "Deliverable scope", value: "Chat automations or raw Python/TS APIs—no turnkey professional studio" },
            { dimension: "Models & cost", value: "BYOK friendly, but lacks role-specialized model routing out of the box" },
            { dimension: "Data & control", value: "Runs locally, but worktree isolation, crash recovery, and UI are DIY" },
          ],
        },
        {
          id: "opencorvus",
          badge: "Local · Verified",
          title: "OpenCorvus Workbench",
          subtitle: "MIT Open Source · Desktop, Web UI & CLI",
          highlighted: true,
          rows: [
            { dimension: "Who verifies quality", value: "Separate verifier subagents run real tests, browser checks & data audits" },
            { dimension: "Deliverable scope", value: "Repos, runnable web apps, live-formula XLSX, editable PPTX, and traceable PDFs" },
            { dimension: "Models & cost", value: "Mix 80+ providers & local models by role with 94.8% prompt-cache efficiency" },
            { dimension: "Data & control", value: "100% local data, OS sandbox + Git worktrees, SQLite resume & mid-run Steer" },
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
      eyebrow: "Real Pain Points · Why You End Up Babysitting AI",
      title: "Three reasons ordinary AI output creates rework—and how we close each gap",
      lead: "Generating a first draft takes seconds. Cleaning up silent shortcuts takes all night. Instead of wishing on longer system prompts, OpenCorvus enforces quality structurally.",
      breaks: [
        {
          id: "self-grading",
          painTag: "Pain 01 · Grading Its Own Homework",
          title: "Cutting corners on failing tests just to say 'All Done!'",
          body: "When a single-loop agent hits a hard bug, it routinely weakens assertions, drops a TODO stub, or agrees with a flawed premise to finish the turn. OpenCorvus strips builders of sign-off authority: an independent verifier subagent in a clean context runs real stress tests, inspects live Chrome screenshots, or audits formulas—bouncing defects back automatically.",
          evidenceLabel: "Safeguard",
          evidenceValue: "Hard separation of builder & verifier",
        },
        {
          id: "hollow-outputs",
          painTag: "Pain 02 · Code-Only Silos vs. Hollow Slides",
          title: "Either stuck in terminal diffs, or pretty decks full of fake numbers",
          body: "Real projects rarely end at a code patch, yet cloud 'one-prompt slide' tools stuff spreadsheets with dead hardcoded cells that break the moment an assumption changes. OpenCorvus drives your local toolchain and native Office engine together—keeping web apps, live recalculating Excel models, PPTX decks, and PDFs locked to one verified dataset.",
          evidenceLabel: "Deliverables",
          evidenceValue: "Code, web apps & live-formula Office in sync",
        },
        {
          id: "context-and-lockin",
          painTag: "Pain 03 · Context Drift & Black-Box Risk",
          title: "Step 40 forgets Step 1—while `--yolo` risks wrecking your repo",
          body: "Long chat histories lose hard constraints after compaction, parallel tasks overwrite each other's files, and adding one forgotten requirement mid-run forces a restart. OpenCorvus pins acceptance rules in the static prompt prefix, isolates parallel work in OS-sandboxed Git worktrees, persists every step in local SQLite, and lets you steer mid-run without losing progress.",
          evidenceLabel: "Foundation",
          evidenceValue: "Isolated worktrees · OS sandbox · Mid-run Steer",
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

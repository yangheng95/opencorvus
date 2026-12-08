import { squadCompositions, FEATURED_COMPOSITION_ID } from "./squad-compositions"
import type { PublicLocale } from "./public-market"

export type GalleryCaseID = "pulse" | "revenue" | "ledger" | "deberta" | "tank"

export type GalleryCaseMediaView = {
  readonly id: string
  readonly label: string
  readonly src: string
  readonly alt: string
  readonly caption: string
}

export type GalleryCaseEntry = {
  readonly id: GalleryCaseID
  readonly badge: string
  readonly title: string
  readonly model: string
  readonly inputLabel: string
  readonly query: string
  readonly outputs: readonly string[]
  readonly evidence: string
  readonly evidenceLabel: string
  /** Wide desktop workbench or deliverable frames rendered full-width at the top of the panel. */
  readonly showcase: readonly GalleryCaseMediaView[]
  /** Compact secondary image rendered inside the metadata rail (used by the Tank game case). */
  readonly image: string | null
  readonly imageAlt?: string
}

/** Case facts, not promises about unseen queries. Model provenance stays visible. */
export function galleryCases(locale: PublicLocale): readonly GalleryCaseEntry[] {
  const zh = locale === "zh-cn"
  const research = squadCompositions.find((entry) => entry.id === FEATURED_COMPOSITION_ID)!
  return [
    {
      id: "pulse",
      badge: zh ? "Code · 对话与审阅" : "Code · Chat & Review",
      title: zh ? "端到端 Web 应用与浏览器自检" : "End-to-end web app with live browser checks",
      model: "GPT-6.1 Sol",
      inputLabel: zh ? "原始任务请求" : "Original request",
      query: zh
        ? "阅读 README.md，零外部依赖构建 Pulse Studio 服务延迟与 SLO 监控应用（index.html、styles.css、app.js、server.mjs）：暗色极简风格、区域筛选与时间窗口切换、p50/p95/p99 SVG 曲线、SLO 错误预算环与可展开接口追踪面板，并校验语法与页面表现。"
        : "Read README.md and build the complete Pulse Studio web application (index.html, styles.css, app.js, and server.mjs with zero external CDN dependencies): Obsidian dark styling, region & time-window filters, SVG p50/p95/p99 latency curves, SLO error-budget ring, and clickable endpoint trace panel. Verify syntax and rendered behavior.",
      outputs: zh
        ? [
            "生成 4 个零外部依赖文件（index.html / styles.css / app.js / server.mjs）",
            "自动调用内置浏览器完成 12 组筛选、6 个追踪面板与桌面/移动端实测",
            "右侧栏 Review 面板保留全部新增文件与逐行差异，交付页面可直接运行",
          ]
        : [
            "4 zero-dependency files generated (index.html, styles.css, app.js, server.mjs)",
            "Autonomous browser checks across 12 filter states, 6 trace panels, desktop & mobile",
            "Right Dock Review panel keeps all 4 file records and line-by-line diff inspectable",
          ],
      evidence: zh ? "/zh-cn/cases/webapp-browser-preview/" : "/cases/webapp-browser-preview/",
      evidenceLabel: zh ? "查看完整交付与实测记录" : "Inspect delivery & verification",
      showcase: [
        {
          id: "workbench",
          label: zh ? "桌面工作台与代码审阅" : "Workbench & live diff",
          src: zh ? "/media/showcase/case-webapp-workbench-dark-zh.png" : "/media/showcase/case-webapp-workbench-dark-en.png",
          alt: zh
            ? "OpenCorvus 最新极简暗色工作台：左侧项目账本、中央 Pulse Studio 交付总结与文件变更记录、右侧 Review 面板展示 index.html 新增差异"
            : "OpenCorvus minimalist Obsidian dark workbench showing the project ledger, Pulse Studio verification summary, File changes card, and Right Dock Review diff for index.html",
          caption: zh
            ? "OpenCorvus 极简暗色桌面工作台：流式验证结论、4 项文件变更记录与右侧栏 Review 实时代码差异。"
            : "OpenCorvus minimalist desktop workbench: streamed verification summary, 4 file change records, and Right Dock Review diff.",
        },
        {
          id: "delivered",
          label: zh ? "实际运行的网页成品" : "Delivered live web app",
          src: "/media/showcase/case-webapp-live-preview.png",
          alt: zh
            ? "由 OpenCorvus 从零构建并在本地实际运行的 Pulse Studio 监控网页，包含延迟分布 SVG 曲线与 84.7% SLO 预算环"
            : "Live running Pulse Studio observability dashboard built from scratch by OpenCorvus, showing KPI cards, p50/p95/p99 SVG latency curves, and an 84.7% SLO error budget ring",
          caption: zh
            ? "实际运行于 localhost:4179 的 Pulse Studio 成品：零 CDN 依赖，含区域筛选、SVG 多分位曲线、SLO 预算环与接口追踪面板。"
            : "Running Pulse Studio deliverable served locally at localhost:4179: zero CDN dependencies, interactive region filters, SVG latency curves, SLO gauge, and endpoint traces.",
        },
      ],
      image: null,
    },
    {
      id: "revenue",
      badge: zh ? "Work · 数据核对与图表" : "Work · Audit & Artifact",
      title: zh ? "多区域营收对账与交互看板" : "Multi-region revenue audit & interactive chart",
      model: "GPT-6.1 Sol",
      inputLabel: zh ? "原始任务请求" : "Original request",
      query: zh
        ? "读取 reconciliation-rules.md、reconcile.mjs 与 regions/ 下四份区域账单 CSV，执行 node reconcile.mjs 生成 reports/q4-summary.csv 并读回交叉核对全部 13 条原始记录，输出净营收/贷项/零金额调节汇总表并发布交互式图表产物，保持原始数据不变。"
        : "Read reconciliation-rules.md, reconcile.mjs, and all four regional CSV files under regions/. Run node reconcile.mjs to generate reports/q4-summary.csv, cross-check every region against the raw records, summarize net revenue, credits, and zero-value adjustments in a table, and publish an interactive chart artifact while keeping source CSVs untouched.",
      outputs: zh
        ? [
            "交叉核对 4 个区域、13 条原始记录，净营收 $402,350.00（零误差）",
            "生成 reports/q4-summary.csv 并保留可追溯来源文件胶囊",
            "发布内置交互图表产物与无框线汇总表，原始 CSV 保持只读",
          ]
        : [
            "Cross-checked 4 regions and 13 raw records: $402,350.00 net revenue (zero discrepancy)",
            "Generated reports/q4-summary.csv with clickable source-file provenance pills",
            "Published an interactive chart artifact alongside a clean Markdown reconciliation table",
          ],
      evidence: zh ? "/zh-cn/cases/revenue-audit/" : "/cases/revenue-audit/",
      evidenceLabel: zh ? "查看对账口径与证据" : "Inspect audit rules & evidence",
      showcase: zh
        ? [
            {
              id: "table",
              label: zh ? "对账汇总与溯源胶囊" : "Reconciliation summary",
              src: "/media/showcase/case-revenue-audit-dark-zh.png",
              alt: zh
                ? "OpenCorvus Work 模式中文暗色界面：展示 q4-summary.csv 来源胶囊、Q4 四区域净营收汇总表与独立交叉核验说明"
                : "OpenCorvus Work mode dark workbench showing q4-summary.csv provenance pill, Q4 regional net revenue table, and verification bullets",
              caption: zh
                ? "Work 模式实时对账交付：极简水平线排版表格、紧凑文件来源胶囊与独立十进制核验记录。"
                : "Work mode live reconciliation delivery: borderless editorial table, compact file provenance pill, and independent decimal verification.",
            },
            {
              id: "chart",
              label: zh ? "交互式图表产物" : "Interactive chart artifact",
              src: "/media/showcase/case-revenue-chart-dark-en.png",
              alt: zh
                ? "OpenCorvus 内置交互图表产物 Q4 Executive Review，展示四大区域净营收柱状图与下载展开工具栏"
                : "OpenCorvus interactive chart artifact Q4 Executive Review showing regional net revenue bars with download and expand controls",
              caption: zh
                ? "同会话发布的交互式图表产物（支持悬停提示、导出与独立窗口展开），下方直接衔接核对表。"
                : "Interactive chart deliverable published inside the conversation (hover tooltips, download, expand) above the reconciled table.",
            },
          ]
        : [
            {
              id: "chart",
              label: "Interactive chart & table",
              src: "/media/showcase/case-revenue-chart-dark-en.png",
              alt: "OpenCorvus Work mode dark workbench showing the published Q4 Executive Review interactive bar chart above the reconciled revenue summary table",
              caption:
                "Published interactive chart artifact (Q4 Executive Review) with download/expand controls right above the source pill and reconciled table.",
            },
            {
              id: "table",
              label: "Full reconciliation table",
              src: "/media/showcase/case-revenue-audit-dark-en.png",
              alt: "OpenCorvus Work mode dark workbench showing the complete Q4 reconciled revenue breakdown table totaling $402,350.00 net revenue across four regions",
              caption:
                "Complete borderless reconciliation table ($402,350.00 net across 11 billable invoices, 4 credits, and 2 zero-value adjustments) plus direct CSV download.",
            },
          ],
      image: null,
    },
    {
      id: "ledger",
      badge: zh ? "Code · Mission 专家团" : "Code · Mission Squad",
      title: zh ? "复式账本缺陷修复与独立审阅" : "Ledger bug fix & independent review",
      model: "GPT-6.1 Sol",
      inputLabel: zh ? "原始 Mission 请求" : "Original Mission request",
      query: zh
        ? "运行 bun test 复现复式账本失败用例，定位并修复 src/rounding.ts（负数分摊对称性与总和守恒）与 src/ledger.ts（幂等冲正去重与禁止重复冲正），补充边界回归测试并执行独立代码审阅；保留未提交 Git 变更供审阅。"
        : "Run bun test to reproduce the failing double-entry ledger tests, fix both defects in src/rounding.ts (negative cent allocation symmetry/sum) and src/ledger.ts (idempotent reversal deduplication & rejecting duplicate reversals), add boundary regression tests, and run independent code review while keeping edits uncommitted.",
      outputs: zh
        ? [
            "Base 专家团协调编排器与独立验证角色（base-tester），耗时 5 分 40 秒",
            "测试从基线失败收敛至 9/9 通过（2,075 次断言）+ 14,014 组独立边界核验",
            "Agent delivery 交付卡片内联预览改动源码，工作区保留干净未提交差异",
          ]
        : [
            "Base Expert Squad coordinated orchestrator + independent base-tester verification (5m 40s)",
            "Tests moved from failing baseline to 9/9 passing (2,075 assertions) + 14,014 review cases",
            "Agent delivery card previews modified source inline with clean unstaged Git diff",
          ],
      evidence: zh ? "/zh-cn/cases/mission-code-review/" : "/cases/mission-code-review/",
      evidenceLabel: zh ? "查看修复差异与审阅报告" : "Inspect diff & review record",
      showcase: [
        {
          id: "mission",
          label: zh ? "Mission 交付与代码预览" : "Mission delivery & code preview",
          src: zh ? "/media/showcase/case-mission-review-dark-zh.png" : "/media/showcase/case-mission-review-dark-en.png",
          alt: zh
            ? "OpenCorvus Code Mission 暗色界面：展示已完成状态、5 分 40 秒耗时、9 项测试 2,075 次断言通过记录、交付内容卡片与 src/ledger.ts 内联代码预览"
            : "OpenCorvus Code Mission dark workbench showing Completed status (5m 40s), 9-test 2,075-assertion verification summary, Agent delivery card, and inline src/ledger.ts code preview",
          caption: zh
            ? "Code · Mission（Base 专家团）实跑完成态：独立审阅如实记录既有局限，交付卡片支持逐文件内联预览。"
            : "Code · Mission (Base Expert Squad) completed state: independent review reports both verified passes and preexisting limitations alongside inline file previews.",
        },
      ],
      image: null,
    },
    {
      id: "deberta",
      badge: zh ? "长程组合 Mission" : "Long-horizon Mission",
      title: zh ? "CUDA 训练、实时网页与论文" : "CUDA training, a live site and a paper",
      model: "GPT-5.6 Sol",
      inputLabel: zh ? "任务要求记录" : "Recorded task requirements",
      query: research.requirements!.map((entry, index) => `${index + 1}. ${entry[locale]}`).join("\n\n"),
      outputs: zh
        ? ["CUDA 实验与结果记录", "模型设计、图表和论文", "可检查的 Git 仓库"]
        : ["CUDA experiments and result records", "Model design, figures and paper", "Inspectable Git repository"],
      evidence: "https://github.com/yangheng95/deberta-v3-absa-public-evidence/tree/ee54b400efac03ed665d86c45653dc4239b4c285",
      evidenceLabel: zh ? "查看公开产物" : "Inspect the public artifacts",
      showcase: [],
      image: null,
    },
    {
      id: "tank",
      badge: zh ? "多轮回流 Mission" : "Multi-round Mission",
      title: zh ? "坦克大战网页游戏" : "A browser tank-battle game",
      model: "DeepSeek V4 Flash",
      inputLabel: zh ? "原始 Query" : "Original query",
      query: "帮我创建一个坦克大战的网页游戏，要求还原全部的原版游戏体验",
      outputs: zh
        ? ["19 项验收要求", "35 关来源数据", "计分修正与数据替换，两轮回流"]
        : ["19 acceptance requirements", "Source data for 35 stages", "Two rounds: scoring repair and data replacement"],
      evidence: locale === "zh-cn" ? "/zh-cn/cases/tank-battle/" : "/cases/tank-battle/",
      evidenceLabel: zh ? "查看交付与证据" : "Inspect delivery and evidence",
      showcase: [],
      image: "/media/tank-battle-case.png",
      imageAlt: zh ? "案例交付的坦克大战游戏画面" : "The delivered tank game",
    },
  ]
}

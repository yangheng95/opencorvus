import { squadCompositions, FEATURED_COMPOSITION_ID } from "./squad-compositions"
import type { PublicLocale } from "./public-market"

export type GalleryCaseID = "self-paper" | "compaction" | "pulse" | "revenue" | "ledger" | "deberta" | "tank"

export type GalleryCaseMediaView = {
  readonly id: string
  readonly label: string
  readonly src: string
  readonly alt: string
  readonly caption: string
  readonly href?: string
  readonly hrefLabel?: string
}

export type GalleryCaseAction = {
  readonly label: string
  readonly href: string
  readonly primary?: boolean
  readonly external?: boolean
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
  readonly actions?: readonly GalleryCaseAction[]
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
      id: "self-paper",
      badge: zh ? "旗舰双专家团 · 自述论文 + 独立审稿 + v2 定稿" : "Flagship Dual-Squad · Self-Paper + Peer Review + v2",
      title: zh ? "OpenCorvus 自述学术系统论文（撰写→审稿→定稿）" : "OpenCorvus writes, peer-reviews & revises its own systems paper",
      model: "GPT-6.2 Sol",
      inputLabel: zh ? "三阶段双专家团长程任务（Research Studio ↔ Academic Paper Review）" : "Three-stage dual-squad pipeline (Research Studio ↔ Academic Paper Review)",
      query: zh
        ? "【阶段 1 · Research Studio 撰写】基于主仓提交 ae772b1d5af8 的真实源码盘点（11 包 / 740,310 行源码 / 310,055 行测试 / 21 份架构规范）、冻结 AutomationBench 与经独立核验的 28,800 组压缩研究，从零编写可复现脚本、claim-ledger 溯源账本、5 张自研矢量出版图、TeX Live 2025 双栏编译 PDF 与零依赖交互式 HTML 论文，严禁虚构引文与数值。\n\n【阶段 2 · Academic Paper Review 独立同行审稿】由 8 角色独立审稿专家团对阶段 1 稿件开展文献、新颖性、逻辑、方法/统计、引文/幻觉与呈现六维审计，输出 review-register.md。\n\n【阶段 3 · Research Studio Camera-Ready v2 定稿】逐条解决全部 13 项审稿意见（0 CRITICAL / 8 MAJOR / 5 MINOR），交付点对点作者回复信、重绘 5 张出版级矢量图并重新编译 19 页双栏 PDF 与 6.39 MB 交互式 HTML，经独立复核与浏览器视觉验收封版。"
        : "[Stage 1 · Research Studio Authoring] Grounded strictly in the pinned HEAD snapshot (ae772b1d5af8: 11 packages, 740,310 source LOC, 310,055 test LOC, 21 architecture specs), frozen AutomationBench facts, and the verified 28,800-outcome compaction study, write a deterministic metrics pipeline, claim-ledger, 5 bespoke vector figures, a compiled TeX Live 2025 two-column PDF, and a standalone interactive HTML paper — zero fabricated numbers or citations.\n\n[Stage 2 · Academic Paper Review] Dispatch the 8-role independent peer-review squad across literature, novelty, logic, methods/facts, citation/hallucination, and presentation to produce review-register.md.\n\n[Stage 3 · Camera-Ready v2 Revision] Resolve all 13 peer-review findings (0 CRITICAL, 8 MAJOR R01–R08, 5 MINOR R09–R13), write a point-by-point author response, rebuild all 5 publication-grade vector figures, recompile the 19-page editorial PDF and 6.39 MB interactive HTML paper, and seal after independent fact-check and fresh browser visual review.",
      outputs: zh
        ? [
            "累计运行 4 小时 34 分、跨 21 个 Agent 会话与 2 支内置专家团（Research Studio + 8 角色 Academic Paper Review）",
            "TeX Live 2025 真实编译 19 页双栏学术 PDF（Libertinus + Inconsolata 出版级排版、13,703 词、0 未定义引用）与 6.39 MB 独立 HTML",
            "独立同行审稿产出 11 份审计报告，识别 0 CRITICAL / 8 MAJOR / 5 MINOR 并全部在 v2 逐条修复（附作者回复信）",
            "真实经历 Fact-Checker 拦截返工、长程压缩溢出、网络 ECONNRESET 续跑恢复及最终绿色封版（42 项交付物）",
          ]
        : [
            "4h 34m end-to-end dual-squad pipeline across 21 agent sessions (Research Studio + 8-role Academic Paper Review)",
            "Real TeX Live 2025 compiled 19-page two-column PDF (Libertinus + Inconsolata editorial typography, 13,703 words, 0 undefined citations) + 6.39 MB standalone HTML",
            "Independent peer review produced 11 audit artifacts (0 CRITICAL, 8 MAJOR, 5 MINOR), all 13/13 resolved in v2 with a point-by-point author response",
            "Authentic long-horizon resilience: real fact-check rejection/repair, mid-flight ECONNRESET recovery, and clean green v2 seal (42 deliverables)",
          ],
      evidence: zh ? "/zh-cn/cases/self-authored-paper/" : "/cases/self-authored-paper/",
      evidenceLabel: zh ? "查看完整三阶段论文与审稿证据" : "Inspect full 3-stage paper & review evidence",
      actions: [
        {
          label: zh ? "在线阅读交互式论文（HTML）" : "Read Interactive Paper (HTML)",
          href: "/papers/self-authored-paper/",
          primary: true,
          external: true,
        },
        {
          label: zh ? "打开 19 页 LaTeX 论文（PDF）" : "Open 19-Page LaTeX PDF",
          href: "/papers/self-authored-paper/opencorvus-systems-paper.pdf",
          external: true,
        },
        {
          label: zh ? "阅读完整工程故事博客" : "Read the Engineering Story",
          href: zh ? "/zh-cn/blog/self-authored-paper/" : "/blog/self-authored-paper/",
        },
        {
          label: zh ? "8 角色审稿台账" : "Peer-Review Register",
          href: "/papers/self-authored-paper/review-register.md",
          external: true,
        },
      ],
      showcase: [
        {
          id: "pdf",
          label: zh ? "19 页出版级 LaTeX PDF（封面与实证）" : "19-page editorial LaTeX PDF (Cover & Fig 4)",
          src: "/media/showcase/case-self-paper-pdf-spread-v2.png",
          href: "/papers/self-authored-paper/opencorvus-systems-paper.pdf",
          hrefLabel: zh ? "打开完整 19 页 PDF" : "Open full 19-page PDF",
          alt: zh
            ? "OpenCorvus 使用 TeX Live 2025（Libertinus + Inconsolata）编译的 19 页双栏出版级 PDF 跨页展示：左页为双色刊头、摘要卡片与 4 指标概览条，右页为嵌入重绘矢量 Figure 4 与着色 Table 4a"
            : "Two-page spread of the 19-page two-column LaTeX PDF compiled with TeX Live 2025 (Libertinus + Inconsolata): Page 1 title masthead, tinted abstract card, and 4-KPI strip alongside Page 14 embedded vector Figure 4 and Table 4a",
          caption: zh
            ? "TeX Live 2025（Libertinus + Inconsolata）编译的出版级 Camera-Ready v2 双栏 PDF（19 页、零未定义引用）：左页呈现双色刊头、摘要卡片与 4 项核心指标条，右页嵌入重绘矢量 Figure 4 与着色数据表。"
            : "Publication-grade Camera-Ready v2 PDF compiled via TeX Live 2025 (Libertinus + Inconsolata, 19 pages, 0 undefined citations): Page 1 masthead and tinted abstract card alongside Page 14 embedded vector Figure 4 and styled Table 4a.",
        },
        {
          id: "pdf-arch",
          label: zh ? "PDF 架构图与基准对比页" : "PDF Architecture & Benchmark Spread",
          src: "/media/showcase/case-self-paper-pdf-arch-v2.png",
          href: "/papers/self-authored-paper/opencorvus-systems-paper.pdf",
          hrefLabel: zh ? "打开完整 19 页 PDF" : "Open full 19-page PDF",
          alt: zh
            ? "编译版 PDF 第 5 页（自研矢量系统架构图 Figure 1 与代码库量化剖析图 Figure 2）与第 17 页（AutomationBench 与生产案例实证图 Figure 5）跨页实拍"
            : "Compiled PDF Page 5 (embedded vector Figure 1 System Architecture and Figure 2 Monorepo Census) alongside Page 17 (Figure 5 Frozen AutomationBench and Live Showcases)",
          caption: zh
            ? "PDF 内嵌矢量图表跨页实拍：第 5 页并排展示双平面系统架构图（Figure 1）与主仓子系统/能力面量化图（Figure 2），第 17 页呈现隔离样本口径的 AutomationBench 与生产案例总览（Figure 5）。"
            : "Embedded vector figures inside the compiled PDF: Page 5 pairs the two-plane System Architecture (Figure 1) and Monorepo Census (Figure 2), while Page 17 presents the isolated AutomationBench and Live Showcase summary (Figure 5).",
        },
        {
          id: "workbench",
          label: zh ? "v2 定稿工作台（42 交付物）" : "v2 Workbench (42 deliverables)",
          src: zh ? "/media/showcase/case-self-paper-mission-dark-zh.png" : "/media/showcase/case-self-paper-mission-dark-en.png",
          alt: zh
            ? "OpenCorvus 极简暗色工作台展示 GPT-6.2 Sol 驱动的 Camera-Ready v2 修订任务绿色已完成状态（52 分 55 秒、54 条文件修改记录与右侧 42 项交付物清单）"
            : "OpenCorvus minimalist Obsidian dark workbench showing the completed GPT-6.2 Sol Camera-Ready v2 Revision Mission (52m 55s, 54 file change records, and Right Dock Deliverables (42))",
          caption: zh
            ? "OpenCorvus 极简暗色工作台（openai/gpt-6.2-sol）：Camera-Ready v2 任务绿色封版，左侧完整保留三阶段任务谱系，中央记录 54 条文件修改，右侧交付栏列出全部 42 项 PDF/HTML/矢量图/账本文件。"
            : "OpenCorvus minimalist dark workbench (openai/gpt-6.2-sol): Camera-Ready v2 sealed green with full 3-stage task history on the left, 54 file change records in the center, and all 42 deliverables in the Right Dock.",
        },
        {
          id: "review",
          label: zh ? "8 角色独立同行审稿（11 审计）" : "8-role Peer Review (11 audits · ZH UI)",
          src: "/media/showcase/case-self-paper-review-dark-zh.png",
          href: "/papers/self-authored-paper/review-register.md",
          hrefLabel: zh ? "打开审稿总台账" : "Open review register",
          alt: zh
            ? "OpenCorvus 暗色工作台展示 Academic Paper Review 专家团完成的独立同行审稿任务，右侧交付栏列出 review-register.md、citation-audit.md、methods-fact-audit.md 等全部 11 份审计文件"
            : "OpenCorvus dark workbench (Chinese UI capture) showing the completed Academic Paper Review Mission with all 11 English audit deliverables in the Right Dock",
          caption: zh
            ? "阶段 2 独立同行审稿（builtin/academic-paper-review，openai/gpt-6.2-sol）：8 位审稿专家从文献、新颖性、逻辑、统计、引文与呈现六维独立审计，汇总交付 11 份审计文件（0 CRITICAL / 8 MAJOR / 5 MINOR）。"
            : "Stage 2 Independent Peer Review (builtin/academic-paper-review, openai/gpt-6.2-sol, captured in Chinese UI): 8 specialist roles audited literature, novelty, logic, methods/facts, citations, and presentation, delivering 11 audit artifacts (0 CRITICAL, 8 MAJOR, 5 MINOR).",
        },
        {
          id: "html",
          label: zh ? "6.39 MB Distill 风格交互 HTML 论文" : "6.39 MB Distill-style HTML paper",
          src: "/media/showcase/case-self-paper-html-hero-v2.png",
          href: "/papers/self-authored-paper/",
          hrefLabel: zh ? "在线打开交互式论文" : "Open interactive HTML paper",
          alt: zh
            ? "OpenCorvus 交付的 6.39 MB 零外部依赖 Distill 风格独立 HTML 论文首页：浅色出版刊头、4 张核心证据卡片、固定章节导航与带主张标签芯片的摘要卡片"
            : "Hero view of the 6.39 MB zero-dependency Distill-style standalone HTML paper with light editorial masthead, 4 evidence-tier KPI cards, sticky contents rail, and claim-linked abstract card",
          caption: zh
            ? "零外部依赖的 6.39 MB Distill 风格交互 HTML 论文：顶部呈现 4 项核心证据卡片与透明自述声明，正文中全部主张芯片均可一键跳转 Claim Ledger 交互检索。"
            : "Zero-dependency 6.39 MB Distill-style interactive HTML paper featuring 4 top-line evidence cards, transparent self-authorship disclosure, and clickable claim chips wired to the embedded Claim Ledger.",
        },
        {
          id: "fig4",
          label: zh ? "v2 重绘矢量实证图（Fig 4）" : "Rebuilt v2 Figure 4 (SVG)",
          src: "/media/showcase/case-self-paper-fig4-v2.png",
          href: "/papers/self-authored-paper/#fig4_compaction_empirical",
          hrefLabel: zh ? "在交互式论文中查看 Figure 4" : "Inspect Figure 4 in HTML paper",
          alt: zh
            ? "经审稿意见 R02/R08/R10 精修重绘后的 Figure 4 矢量图：显式 0-1 与 0-6 刻度锚点、80 轨迹/单元 × 5 种子样本标注、完整无障碍长描述与表格交叉链接"
            : "Rebuilt v2 Figure 4 vector graphic addressing peer-review findings R02, R08, and R10 with explicit 0-1 and 0-6 scale anchors, 80 trajectories/cell x 5 seeds annotations, NR markings, and accessible long description",
          caption: zh
            ? "按审稿意见 R02 / R08 / R10 精修后的 v2 Figure 4：补齐 0–1 / 0–6 刻度锚点、清晰区分 4/6/8 策略口径与 NR 缺失项，并在图注下方附带完整无障碍长描述。"
            : "v2 Figure 4 refined directly from peer-review findings R02, R08, and R10: adds explicit 0–1 and 0–6 scale anchors, clarifies 4/6/8 policy scopes and NR markers, and includes an accessible long description.",
        },
      ],
      image: null,
    },
    {
      id: "compaction",
      badge: zh ? "旗舰长程 · Research Studio · v1→v2 重开" : "Flagship · Research Studio · v1→v2 Reopen",
      title: zh ? "5 小时多专家上下文压缩实证研究（v1→v2）" : "5-hour multi-expert compaction study (v1→v2)",
      model: "GPT-6.1 Sol",
      inputLabel: zh ? "两阶段长程 Mission（v1 交付 + 终态重开 v2）" : "Two-stage Mission (v1 delivery + terminal v2 reopen)",
      query: zh
        ? "【阶段 1 · v1】基于 240 条多轮轨迹语料（18,400 回合）开展上下文压缩策略可复现研究：对比 5 种策略 + 2 组消融 × 3 档 Token 预算 × 5 随机种子（25,200 组结果），计算 Bootstrap 95% 置信区间与 Holm-Bonferroni 校正 Wilcoxon 检验，经独立 Fact-Checker 逐数核验后发布交互式 HTML 报告并完成浏览器视觉验收。\n\n【阶段 2 · 终态重开 v2】在 v1 完成态直接追加需求：完整保留全部 82 个 v1 文件字节不变，新增第 6 种混合策略 hybrid-salience-pointer（+3,600 组评测）与 150 轮失效模式三分类剖析，经 Fact-Checker 重新零误差核验并更新交互报告与 v1→v2 修订日志。"
        : "[Stage 1 · v1] Run a reproducible empirical study of context compaction on 240 multi-turn trajectories (18,400 turns): evaluate 5 strategies + 2 ablations × 3 token budgets × 5 seeds (25,200 outcomes) with paired bootstrap 95% CIs and Holm-Bonferroni Wilcoxon tests, independently verified by research-studio-fact-checker and visually reviewed in a real browser.\n\n[Stage 2 · Terminal Reopen v2] Reopen the completed Mission while keeping all 82 v1 files byte-for-byte intact: add a 6th strategy hybrid-salience-pointer (+3,600 outcomes), add a 150-turn failure-mode taxonomy, pass independent fact-check with zero numeric error, and publish an updated standalone report with a v1→v2 revision log.",
      outputs: zh
        ? [
            "连续运行 5 小时 08 分、4 角色 29 次专家接力、140 项引擎产物与 150 项交付文件",
            "28,800 组评测结果，Fact-Checker 独立复算零数值误差（CI 最大偏差 9.09e-13）",
            "产出 962.6 KB 独立交互式 HTML 研究报告、109.8 KB Markdown 论文与 12 张自研 SVG 图表",
            "真实经历编排器打回修复、长程上下文压缩续跑，以及预览端口中断时的诚实拦截与恢复封版",
          ]
        : [
            "5h 08m continuous run: 29 multi-expert occurrences across 4 specialist roles, 140 engine artifacts, 150 deliverables",
            "28,800 evaluated outcomes verified independently by Fact-Checker with zero numeric discrepancy (max CI error 9.09e-13)",
            "Delivered a 962.6 KB standalone interactive HTML report, 109.8 KB Markdown archive, and 12 bespoke desktop/mobile SVG figures",
            "Real orchestrator repair loop, live context-compaction survival, and honest visual-gate block + recovery before final seal",
          ],
      evidence: zh ? "/zh-cn/cases/long-horizon-research/" : "/cases/long-horizon-research/",
      evidenceLabel: zh ? "查看完整 5 小时实验与 v1→v2 证据" : "Inspect full 5-hour & v1→v2 evidence",
      showcase: [
        {
          id: "workbench",
          label: zh ? "工作台与 150 项交付物" : "Workbench & 150 deliverables",
          src: zh ? "/media/showcase/case-long-horizon-mission-dark-zh.png" : "/media/showcase/case-long-horizon-mission-dark-en.png",
          alt: zh
            ? "OpenCorvus 最新极简暗色工作台展示 5 小时 Research Studio 长程 Mission：绿色已完成状态、左侧 20+ 节点专家时间轨、中央 91 条文件修改记录与右侧 150 项交付物列表"
            : "OpenCorvus minimalist Obsidian dark workbench showing the completed 5-hour Research Studio Mission with multi-expert timeline rail, 91 file change records, and Right Dock Deliverables (150)",
          caption: zh
            ? "OpenCorvus 极简暗色工作台：Research Studio 专家团终态封版，左侧完整保留多轮专家执行轨，中央呈现 91 条文件修改与统计核验结论，右侧栏提供全部 150 项交付物下载。"
            : "OpenCorvus minimalist desktop workbench: completed Research Studio Mission showing the multi-expert timeline rail, 91 file change records, statistical caveats, and Right Dock Deliverables (150).",
        },
        {
          id: "failures",
          label: zh ? "150 轮失效模式 95% 置信区间图" : "150-turn failure taxonomy (95% CI)",
          src: "/media/showcase/case-long-horizon-report-failures.png",
          alt: zh
            ? "由 OpenCorvus 生成并经独立核验的三面板 150 轮失效模式 95% Bootstrap 置信区间森林图，对比六种策略在过期覆盖、数值约束丢失与前置依赖断裂上的表现"
            : "Three-panel 150-turn failure-mode 95% trajectory-bootstrap CI chart generated and verified by OpenCorvus comparing six strategies across stale overrides, dropped numeric facts, and broken prerequisites",
          caption: zh
            ? "v2 终态重开新增的三面板 150 轮失效剖析图：hybrid-salience-pointer 在 2K 预算即消除过期覆盖（0.0），并在 4K/8K 将三类错误全部压至零。"
            : "Additive v2 three-panel 150-turn failure taxonomy: hybrid-salience-pointer cuts stale overrides to 0.0 at 2K tokens and eliminates all three error classes at 4K/8K.",
        },
        {
          id: "pareto",
          label: zh ? "8 策略帕累托前沿 4 面板图" : "8-policy Pareto frontier (4 panels)",
          src: "/media/showcase/case-long-horizon-report-charts.png",
          alt: zh
            ? "OpenCorvus 生成的 4 面板帕累托前沿散点图，展示总体、短程、中程与长程区间下 8 种压缩策略在 2000/4000/8000 Token 预算下的综合得分"
            : "Four-panel Pareto frontier plot generated by OpenCorvus comparing all eight compaction policies across Overall, Short, Medium, and Long regimes at 2000, 4000, and 8000 modeled tokens",
          caption: zh
            ? "自研内联 SVG 四面板帕累托前沿图（总体 / 短程 / 中程 / 长程）：清晰展示加入 hybrid-salience-pointer 后前沿整体上移。"
            : "Bespoke inline SVG four-panel Pareto frontier (Overall / Short / Medium / Long) showing how adding hybrid-salience-pointer shifts the frontier.",
        },
        {
          id: "report",
          label: zh ? "962 KB 独立交互式研究报告" : "962 KB standalone HTML report",
          src: "/media/showcase/case-long-horizon-report-hero.png",
          alt: zh
            ? "OpenCorvus 交付的 962.6 KB 独立交互式 HTML 研究报告首页，包含研究问题、决策置信度标识、执行摘要与 v1→v2 修订日志"
            : "Hero view of the 962.6 KB standalone HTML research report delivered by OpenCorvus with decision confidence callout, executive answer, and v1-to-v2 revision log",
          caption: zh
            ? "零外部依赖的 962.6 KB 独立 HTML 研究报告：包含决策置信度分级、执行摘要、显式离线局限声明与完整 v1→v2 修订日志。"
            : "Zero-dependency 962.6 KB standalone HTML primary report featuring decision confidence grading, executive answer, explicit offline limits, and v1→v2 revision log.",
        },
      ],
      image: null,
    },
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
              label: "对账汇总与溯源胶囊",
              src: "/media/showcase/case-revenue-audit-dark-zh.png",
              alt: "OpenCorvus Work 模式中文暗色界面：展示 q4-summary.csv 来源胶囊、Q4 四区域净营收汇总表与独立交叉核验说明",
              caption: "Work 模式实时对账交付：极简水平线排版表格、紧凑文件来源胶囊与独立十进制核验记录。",
            },
            {
              id: "chart",
              label: "交互式图表产物",
              src: "/media/showcase/case-revenue-chart-dark-en.png",
              alt: "OpenCorvus 内置交互图表产物 Q4 Executive Review，展示四大区域净营收柱状图与下载展开工具栏",
              caption: "同会话发布的交互式图表产物（支持悬停提示、导出与独立窗口展开），下方直接衔接核对表。",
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

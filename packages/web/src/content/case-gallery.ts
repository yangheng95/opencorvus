import type { PublicLocale } from "./public-market"

export type GalleryCaseID = "meridian-quant" | "obsidian-bastion" | "self-paper"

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

export type GalleryQualityCatch = {
  readonly trap: string
  readonly intercept: string
  readonly verified: string
}

export type GalleryCaseEntry = {
  readonly id: GalleryCaseID
  readonly badge: string
  readonly title: string
  readonly model: string
  readonly qualityCatch: GalleryQualityCatch
  readonly inputLabel: string
  readonly query: string
  readonly outputs: readonly string[]
  readonly evidence: string
  readonly evidenceLabel: string
  readonly actions?: readonly GalleryCaseAction[]
  /** Wide desktop workbench or deliverable frames rendered full-width at the top of the panel. */
  readonly showcase: readonly GalleryCaseMediaView[]
  /** Compact secondary image rendered inside the metadata rail. */
  readonly image: string | null
  readonly imageAlt?: string
}

/** High-signal flagship case facts. Model provenance and honest limits stay visible. */
export function galleryCases(locale: PublicLocale): readonly GalleryCaseEntry[] {
  const zh = locale === "zh-cn"
  return [
    {
      id: "meridian-quant",
      badge: zh
        ? "数据 + Office 同源交付 · 在线终端 + 628K 活公式 Excel + 15 页 PPTX"
        : "Data + Live Office · Interactive Terminal + 628K-Formula Excel + 15-Slide PPTX",
      title: zh
        ? "Meridian Systematic：跨资产量化实证、独立审计与投委会全套材料"
        : "Meridian Systematic: Audited Cross-Asset Quant Research & Full IC Pack",
      model: "GPT-6.2 Sol",
      qualityCatch: {
        trap: zh
          ? "普通 AI 只要脚本跑出净值就会直接排版画漂亮 PPT，既不查训练/测试窗口重叠泄漏，也常常把表格写成死数字。"
          : "Ordinary agents render flattering slides as soon as a script prints returns—ignoring train/test window leakage and pasting dead spreadsheet numbers.",
        intercept: zh
          ? "独立风控审计团现场抓出 CPCV 跨折状态泄漏（MR-GOV-01），冻结汇报生成并唤醒上游重算，如实得出“零成本仍跑输 60/40，建议不配置”的诚实结论。"
          : "Independent risk auditors caught CPCV split-state leakage (MR-GOV-01), halted slide export, triggered upstream partition repair, and issued an honest 'DO NOT ALLOCATE' verdict.",
        verified: zh
          ? "零 CDN 浏览器实跑回测终端 + 628,442 条活公式 Excel + 15 页原生图表 PPTX，1,400 个数值点逐位对齐。"
          : "Zero-CDN live browser terminal + 628,442-formula Excel workbook + 15-slide editable PPTX reconciled across 1,400 data points.",
      },
      inputLabel: zh
        ? "单份机构级委托书驱动多专家团 6.5 小时闭环（市场数据冻结 → 防过拟合 Python 引擎 → 终端/Excel/PPTX 并行交付 → 四路独立风控对抗审计与上游整改）"
        : "One institutional brief driving a 6.5h multi-squad loop (Live Market Data Freeze → Anti-Overfitting Python Engine → Parallel Terminal/Excel/PPTX → 4-Role Independent Adversarial Audit & Upstream Remediation)",
      query: zh
        ? "交付一份严禁虚构价格、严禁前视偏差的机构买方委托书 MISSION_BRIEF.md，让修复四项底层 Bug 后的 OpenCorvus（openai/gpt-6.2-sol · Full access）在单次长程多专家团 Mission 中，端到端打通五个割裂部门：\n\n1. 真实公开市场数据冻结（Research Studio）：抓取 14 只机构跨资产 ETF 十年复权日频行情（Yahoo Finance，2,513 交易日 / 35,182 条 K 线）与 4 项美联储 FRED 宏观利率序列，严格执行 T+2 纽约证交所交易日宏观滞后、零向后填补与字节级离线复现；\n2. 规范 Python 量化引擎与防过拟合统计（Advanced）：交付 MA-SysFactor 四因子风控引擎、Walk-Forward 滚动样本外、CPCV/CSCV PBO、DSR/PSR、9 组参数高原、0–50 bps 成本衰减与 16 项未来价格扰动防前视测试（max_abs_diff = 0.0）；\n3. 三路并行生产级交付：449 KB 零 CDN 在线交互回测终端（Python–TypeScript 逐日对齐误差 1.78e-15，中英双语/暗浅主题/CSV+JSON 导出）、12.34 MB 含 628,442 条活公式的 7 工作表 Excel 归因模型、以及 15 页可编辑投委会 PPTX（12 表 / 6 原生图表 / 1,400 数值点 1e-12 对齐）；\n4. 独立风控对抗审计（Internal Audit）：四名审计专家现场抓出 CPCV 跨折状态泄漏（MR-GOV-01），自动触发上游量化/Excel/终端三方定点整改并向投委会出具诚实否决结论（DO NOT ALLOCATE）。"
        : "Hand upgraded OpenCorvus (openai/gpt-6.2-sol · Full access) one zero-fabrication institutional mandate (MISSION_BRIEF.md) and let a single multi-squad Mission bridge five siloed buy-side departments end-to-end:\n\n1. Real public market-data freeze (Research Studio): capture 10 years of adjusted daily OHLCV for 14 liquid cross-asset ETFs (2,513 XNYS sessions / 35,182 bars) plus 4 official FRED macro series with strict two-session macro lag, zero backfill, and byte-identical offline rebuilds;\n2. Canonical anti-overfitting Python engine (Advanced): build the MA-SysFactor multi-factor engine, Walk-Forward OOS, CPCV/CSCV PBO, DSR/PSR, 9-cell parameter plateau, 0–50 bps cost decay, and 16 future-price lookahead shock checks (max_abs_diff = 0.0);\n3. Three-way parallel delivery: a 449 KB zero-CDN interactive browser backtesting terminal (1.78e-15 Python–TypeScript daily parity, EN/ZH, dark/light, CSV/JSON export), a 12.34 MB 7-sheet Excel workbook with 628,442 live formulas, and an editable 15-slide Investment Committee PPTX (12 native tables, 6 native charts, 1,400 points reconciled at 1e-12);\n4. Independent adversarial risk audit (Internal Audit): four parallel auditors caught real CPCV split-state leakage (MR-GOV-01), automatically triggered upstream Python/Excel/Terminal remediation, and delivered an honest 'DO NOT ALLOCATE' committee verdict.",
      outputs: zh
        ? [
            "6 小时 31 分（42 个 Agent 会话、2,411 轮、3.12 亿输入 token）：全量 KV Cache 命中率 94.8%（稳态 95.3%）、18/18 次 Compaction 0 报错、132 次后台 process 轮询 0 误杀、36/54 次 capability_search 一步自动激活、0 异常中止",
            "在线零 CDN 交互量化终端（/demos/meridian-quant/）：5 大视图实时调参回测（中位 4.94 ms / p95 8.29 ms / 最大 10.81 ms），2,513 交易日 × 5 预设 Python–TypeScript 最大误差 1.78e-15，支持中英/暗浅切换与 CSV/JSON 导出",
            "12.34 MB 活公式 Excel（628,442 条公式零错误，Excel 16.0 COM 实测 4→14→4 bps 联动误差 3e-16）+ 15 页投委会 PPTX（1,400 点 1e-12 对齐，封面诚实给出 DO NOT ALLOCATE）",
            "27 KB 独立风控对抗审计报告：现场抓出 CPCV 跨折状态泄漏（MR-GOV-01），自动唤醒上游提交 d7bc7be 完成分区隔离修复并通过 16 项 Python 测试与 17 项子测试全绿",
          ]
        : [
            "6h 31m across 42 agent sessions, 2,411 turns, and 312.06M input tokens: 94.8% overall KV prompt-cache hit rate (95.3% steady-state), 18/18 compactions with 0 errors, 132 background process polls with 0 false kills, 36/54 one-step capability auto-reveals, and 0 aborts",
            "Live zero-CDN interactive quant terminal (/demos/meridian-quant/): 5 views with live factor/cost/lag controls (median 4.94 ms, p95 8.29 ms, max 10.81 ms), 1.78e-15 max Python–TypeScript diff across 5 presets × 2,513 sessions, EN/ZH, dark/light, and CSV/JSON export",
            "12.34 MB live-formula Excel workbook (628,442 formulas, 0 errors, Excel 16.0 COM live 4→14→4 bps recalc matched to 3e-16) + 15-slide IC PPTX (1,400 points reconciled at 1e-12; honest 'DO NOT ALLOCATE' cover)",
            "27 KB independent adversarial risk audit: caught real CPCV split-state leakage (MR-GOV-01), automatically triggered upstream commit d7bc7be partition isolation, and verified 16 passed Python tests / 17 subtests",
          ],
      evidence: zh ? "/zh-cn/cases/meridian-quant/" : "/cases/meridian-quant/",
      evidenceLabel: zh ? "查看 6.5 小时全链路遥测、审计发现与五件套档案" : "Inspect 6.5h telemetry, audit findings & 5-deliverable archive",
      actions: [
        {
          label: zh ? "立即打开在线量化回测终端（零 CDN）" : "Launch Live Quant Terminal (Zero CDN)",
          href: "/demos/meridian-quant/",
          primary: true,
          external: true,
        },
        {
          label: zh ? "下载 15 页投委会 PPTX" : "Download 15-Slide IC Deck (.pptx)",
          href: "/demos/meridian-quant/deliverables/Meridian-Quant-IC-Deck.pptx",
          external: true,
        },
        {
          label: zh ? "下载 628K 活公式 Excel" : "Download 628K-Formula Excel (.xlsx)",
          href: "/demos/meridian-quant/deliverables/Meridian-Quant-Attribution-Model.xlsx",
          external: true,
        },
        {
          label: zh ? "阅读 94.8% KV Cache 与对抗审计实录" : "Read the 94.8% KV Cache & Audit Story",
          href: zh ? "/zh-cn/blog/meridian-quant/" : "/blog/meridian-quant/",
        },
        {
          label: zh ? "查看完整技术档案" : "Full Case Archive",
          href: zh ? "/zh-cn/cases/meridian-quant/" : "/cases/meridian-quant/",
        },
      ],
      showcase: [
        {
          id: "overview",
          label: zh ? "实时交互终端 · 总览与悬停十字线" : "Live Terminal · Overview & Crosshair",
          src: zh ? "/media/showcase/case-meridian-overview-light-zh.png" : "/media/showcase/case-meridian-overview-dark-en.png",
          href: "/demos/meridian-quant/",
          hrefLabel: zh ? "在线交互调参体验" : "Launch live terminal",
          alt: zh
            ? "Meridian Systematic 量化研究终端浅色中文界面：左侧实时调整四因子权重、目标波动率、单只 ETF 上限、再平衡频率与 25 bps 单边成本，右侧实时绘制滚动样本外净值曲线与历史压力区间水下回撤图"
            : "Meridian Systematic Obsidian dark terminal overview showing live factor sliders, 18.7 ms core replay across 2,196 scored sessions, interactive equity crosshair hover, and underwater drawdown chart with shaded crises",
          caption: zh
            ? "零 CDN 浏览器实跑回测终端（中英双语 + 黑曜石/浅色切换）：拖动因子权重、波动率目标、交易成本或执行滞后即可在约 5–18 ms 内重算全部 2,513 个纽约证交所交易日并实时对比四大基准。"
            : "Zero-CDN live browser backtesting terminal (EN/ZH + Obsidian/Light): adjust factor weights, target vol, bps costs, or execution lag to recompute 2,513 XNYS sessions in ~5–18 ms against four institutional benchmarks.",
        },
        {
          id: "governance",
          label: zh ? "过拟合治理 · DSR / PBO / 样本外与成本衰减" : "Overfitting Governance · DSR / PBO / Cost Decay",
          src: zh ? "/media/showcase/case-meridian-governance-zh.png" : "/media/showcase/case-meridian-governance-en.png",
          href: "/demos/meridian-quant/",
          hrefLabel: zh ? "在终端查看治理面板" : "Inspect Governance view",
          alt: zh
            ? "Meridian Systematic 过拟合治理面板：明确披露 2,196 个计分交易日内两项策略净年化收益与净夏普均低于 60/40 但最大回撤更浅，展示 DSR 61.30%、PSR 63.72%、PBO 15.00%、留出期净夏普 -1.54、滚动样本内外表与参数平台热力图"
            : "Meridian Systematic Overfitting Governance view displaying honest 60/40 comparison banner, DSR 61.30%, PSR 63.72%, PBO 15.00%, Holdout net Sharpe -1.54, Walk-Forward IS vs OOS table, and 2D Parameter Plateau",
          caption: zh
            ? "独立审计触发上游整改后的过拟合治理视图：正面披露 DSR 61.30%（单侧 p=0.387）、PBO 15.00%、10 折 Walk-Forward 样本外退化、参数高原与零成本仍跑输 60/40 的实证边界。"
            : "Post-audit Overfitting Governance panel: surfaces DSR 61.30% (p=0.387), PBO 15.00%, 10-fold Walk-Forward IS/OOS degradation, 2D parameter plateau, and the explicit disclosure that both presets trail 60/40 even at 0 bps.",
        },
        {
          id: "ic-cover",
          label: zh ? "投委会 15 页 PPTX · 诚实否决封面" : "15-Slide IC Deck · Honest 'Do Not Allocate' Cover",
          src: "/media/showcase/case-meridian-ic-cover.png",
          href: "/demos/meridian-quant/deliverables/Meridian-Quant-IC-Deck.pptx",
          hrefLabel: zh ? "下载完整 15 页 PPTX" : "Download 15-slide PPTX",
          alt: zh
            ? "Meridian Systematic 投委会演示文稿第 1 页封面：标题 Lower drawdowns. Weaker net returns.，直接给出 DECISION / DO NOT ALLOCATE，并列明 MA 1.0x vs 60/40 年化收益 3.13% vs 8.53%、最大回撤 -11.43% vs -21.29%"
            : "Meridian Systematic Investment Committee deck Slide 1 cover: 'Lower drawdowns. Weaker net returns.' with headline 'DECISION / DO NOT ALLOCATE' and MA 1.0x vs 60/40 trade-off (3.13% vs 8.53% CAGR, -11.43% vs -21.29% max drawdown)",
          caption: zh
            ? "拒绝报喜不报忧的机构级投委会路演稿（15 页可编辑 PPTX / 12 张原生表 / 6 张嵌入式图表 / 1,400 点 1e-12 对齐）：封面直接基于实证数据给出 DECISION: DO NOT ALLOCATE。"
            : "Institutional Investment Committee deck refusing cherry-picked hype (15 editable slides, 12 native tables, 6 embedded charts, 1,400 points reconciled at 1e-12): leads on Slide 1 with 'DECISION / DO NOT ALLOCATE'.",
        },
        {
          id: "anatomy",
          label: zh ? "组合剖析 · 资产敞口与 14-ETF 贡献瀑布" : "Portfolio Anatomy · Weights & 14-ETF Waterfall",
          src: "/media/showcase/case-meridian-anatomy-zh.png",
          href: "/demos/meridian-quant/",
          hrefLabel: zh ? "打开组合剖析视图" : "Open Portfolio Anatomy",
          alt: zh
            ? "Meridian Systematic 组合剖析界面：上方为股票/利率/信用债/实物资产四大类持仓总敞口堆叠面积图，下方为 14 只 ETF 与现金、费用、融资组成的净收益贡献瀑布图"
            : "Meridian Systematic Portfolio Anatomy view showing stacked asset-class gross exposure over time and 14-ETF plus cash, fees, and financing net-return contribution waterfall bridge",
          caption: zh
            ? "逐日持仓与收益分解剖析：实时渲染四大资产大类堆叠敞口、14 只 ETF + 现金/费用/融资瀑布桥接图、因子收益分解与 14×14 已实现相关系数矩阵。"
            : "Daily holdings and P&L decomposition: stacked asset-class exposure, 14-ETF + cash/fee/financing attribution waterfall, factor return breakdown, and 14×14 realized Pearson correlation heatmap.",
        },
        {
          id: "calendar",
          label: zh ? "日历与历史危机压力测试矩阵" : "Monthly Calendar & Crisis Stress Matrix",
          src: "/media/showcase/case-meridian-calendar-zh.png",
          href: "/demos/meridian-quant/",
          hrefLabel: zh ? "查看压力测试矩阵" : "Open Calendar & Stress",
          alt: zh
            ? "Meridian Systematic 日历与压力测试视图：上方为按年按月着色的月度净收益热力表，下方为 2018 Q4、COVID-19、2022 通胀熊市与 2023-2026 高利率维持期四大历史危机对比矩阵"
            : "Meridian Systematic Calendar and Stress view showing color-coded monthly return heatmap and 4-regime historical crisis stress matrix across 2018 Q4, COVID-19, 2022 Inflation Bear, and Higher for Longer",
          caption: zh
            ? "全样本月度收益热力日历与 4 大历史危机压力矩阵（2018 Q4、2020 COVID-19、2022 通胀熊市、2023–2026 高利率期），量化展示回撤保护与牛市机会成本的真实权衡。"
            : "Monthly return heatmap and four-regime historical stress matrix (2018 Q4, COVID-19, 2022 Inflation Bear, Higher for Longer) quantifying downside protection vs. bull-market opportunity cost.",
        },
        {
          id: "ic-cost",
          label: zh ? "成本衰减实证 · 0 bps 仍跑输 60/40" : "Economics · Trailing 60/40 Even at 0 bps",
          src: "/media/showcase/case-meridian-ic-cost.png",
          href: "/demos/meridian-quant/deliverables/Meridian-Quant-IC-Deck.pptx",
          hrefLabel: zh ? "下载 PPTX 查看第 6 页" : "Download PPTX (Slide 6)",
          alt: zh
            ? "投委会演示文稿第 6 页：标题 Zero trading cost does not close the gap，展示 0/5/10/25/50 bps 成本扫描柱状图及 MA 1.0x (-5.34 pp) 与 MA 1.25x (-5.95 pp) 在 0 bps 下已落后 60/40 的交易与融资拖累表"
            : "Investment Committee deck Slide 6 ('Zero trading cost does not close the gap'): 0–50 bps cost sweep bar chart and annual trading/funding drag table showing -5.34 pp and -5.95 pp gaps at zero cost",
          caption: zh
            ? "投委会第 6 页实证图：0/5/10/25/50 bps 双向成本扫描证明策略落后并非手续费所致——即便 0 bps 交易费，MA 1.0x 与 1.25x 仍分别落后同价重估的 60/40 达 5.34 与 5.95 个百分点。"
            : "IC Deck Slide 6: 0–50 bps matched cost sweep proving underperformance is structural rather than fee-driven—even at 0 bps, MA 1.0x and 1.25x trail equally repriced 60/40 by 5.34 pp and 5.95 pp.",
        },
        {
          id: "workbench",
          label: zh ? "修复版 Harness 工作台实拍（Cache hit 96%）" : "Upgraded Harness Workbench (Cache hit 96%)",
          src: "/media/showcase/case-meridian-workbench-en.png",
          href: "/demos/meridian-quant/deliverables/independent-risk-audit.md",
          hrefLabel: zh ? "阅读 27 KB 独立风险审计报告" : "Read 27 KB independent audit",
          alt: zh
            ? "OpenCorvus Corvus Satin 工作台实拍：左侧展开 meridian-quant-v2 8 项跨专家团任务树，中央展示独立审计验证分区隔离后 PBO 保持 15%（3/20）的结论，底部状态栏实时显示 Cache hit 96% 与 7.1M tok"
            : "OpenCorvus Corvus Satin workbench showing the 8-task meridian-quant-v2 multi-squad tree, independent PBO partition-isolation verification summary, and live telemetry bar displaying Cache hit 96% across 7.1M tokens",
          caption: zh
            ? "四项 Harness 根因修复后的实时工作台：左侧完整追踪 8 项跨专家团接力任务，底部状态栏实测单轮长程任务 KV Cache 命中率高达 96%（全 42 会话 3.12 亿 token 总命中 94.8%）。"
            : "Inside the upgraded Corvus Satin workbench after our four harness root-cause fixes: 8 coordinated cross-squad tasks in the left rail and live telemetry displaying Cache hit 96% (94.8% across all 42 sessions / 312.06M tokens).",
        },
      ],
      image: null,
    },
    {
      id: "obsidian-bastion",
      badge: zh ? "应用从 0 到 1 · 104 KB 在线可玩游戏 + Chrome 实机验收" : "Full App From Zero · 104 KB Playable Game + Live Chrome QA",
      title: zh
        ? "《黑曜防线：弹道堡垒》零手工补丁直出的 60fps 战术塔防游戏"
        : "Obsidian Bastion: Zero-Patch 60fps Playable Destructible-Terrain Game",
      model: "GPT-6.2 Sol",
      qualityCatch: {
        trap: zh
          ? "代码能编译通过不代表界面能用——单循环编程工具不看真实渲染画面，交出的前端常常图层遮挡、双语切换闪烁、边界交互卡死。"
          : "Clean compilation doesn't mean a usable UI—single-loop coding tools skip live visual inspection, shipping overlapping HUD layers and broken edge interactions.",
        intercept: zh
          ? "在 46/46 项确定性物理与电网单测全绿后，独立视觉验收打开可见 Chrome 逐帧核查 22 张截图，揪出 4 处射程遮挡与提示瑕疵并在同轮自动修复。"
          : "After 46/46 deterministic simulation tests passed, visible-Chrome walkthrough reviewed 22 screenshots, caught 4 HUD/editor UX flaws, and repaired them in-run.",
        verified: zh
          ? "104 KB 零外部依赖纯静态成品：含 6 大战役、拆桥实时改道、多跳电网与带连通校验的地图编辑器，点开即玩。"
          : "104 KB zero-dependency static bundle featuring 6 campaigns, live bridge-demolition rerouting, power relays, and an OB1 Map Editor—playable right now.",
      },
      inputLabel: zh
        ? "单次不中断 Mission（一份 GAME_BRIEF 规格 → 架构 → 实现 → 46 项独立单测 → Chrome 视觉修复 → 104 KB 成品）"
        : "Single uninterrupted Mission (one GAME_BRIEF → architecture → build → 46 independent tests → Chrome repair → 104 KB release)",
      query: zh
        ? "只下发一份完整的 GAME_BRIEF.md，让升级后的 OpenCorvus（builtin/advanced · openai/gpt-6.2-sol）在一次不中断运行中，零外部依赖（纯 TypeScript + Canvas2D + Web Audio 合成）从零交付并自主验收《黑曜防线：弹道堡垒》：\n\n1. 物理弹道与可破坏地形：重力抛物线迫击炮（含移动提前量）、高地 +20% 射程、裂岩三阶段破坏、地震炸药与重炮拆桥触发实时流场改道（并保护最后一条安全通路）、弹坑减速 25%；\n2. 多跳电网拓扑：60 MW 基础电容、跨峡谷手动拉线中继、地热反应堆 +40 MW、破坏者/炮兵断电威胁与 1.45× 电网超载爆发；\n3. 6 大手写战区（3 种地貌）+ 无尽围城 + 3 名多阶段 Boss（攻城钻机、钢铁巨像、无畏利维坦）+ 带实时路径校验与 OB1 分享码的地图编辑器 + 中英双语实时切换 + 独立无头单测与可见 Chrome 逐帧验收修复。"
        : "Hand upgraded OpenCorvus (builtin/advanced · openai/gpt-6.2-sol) one complete GAME_BRIEF.md and let a single uninterrupted Mission deliver and verify OBSIDIAN BASTION from scratch with zero external runtime dependencies (pure TypeScript + Canvas2D + procedural Web Audio):\n\n1. True ballistics & destructible terrain: gravity-arc mortars with moving-target lead, +20% high-ground range, 3-stage rock fracturing, bridge demolition via seismic charges and tier-III shells triggering live flow-field rerouting (while guarding the sole safe span), and 25% crater slow;\n2. Multi-hop power-grid topology: 60 MW base capacitor, manual cross-chasm relay wiring, +40 MW geothermal reactors, Saboteur/Artillery relay outages, and 1.45× Grid Overdrive;\n3. 6 authored campaigns across 3 biomes + Endless Siege + 3 multi-phase bosses (Siege Driller, Iron Colossus, Dreadnought Leviathan) + live Map Editor with route validation and OB1 share codes + instant EN/ZH switching + independent headless tests and visible-Chrome visual review & repair.",
      outputs: zh
        ? [
            "单次不中断运行 3 小时 28 分（20 个 Agent 会话、1,357 轮推理）：0 报错、0 次 MessageAbortedError、87.2% KV 提示词缓存命中率、8 个隔离 Git Worktree",
            "零手工打补丁直接产出 104 KB 纯静态成品（index.html 371 B / main.js 93.4 KB / styles.css 10.2 KB），点击即可在浏览器 60fps 畅玩",
            "独立测试工程师编写 46 / 46 项确定性单测全绿（1,513 次断言），覆盖弹道、拆桥改道、电网断路、3 名多阶段 Boss、回放确定性与 OB1 编解码",
            "可见 Chrome 人工逐图核查（22 张截图）自主揪出 4 项提示/交互/特效细节，并在同一次运行内自动完成修复、复验与打包",
          ]
        : [
            "Single uninterrupted 3h 28m run across 20 agent sessions and 1,357 turns: 0 errors, 0 MessageAbortedError, 87.2% KV prompt-cache hit rate, and 8 isolated Git worktrees",
            "Zero manual patching: ships a 104 KB zero-dependency static bundle (index.html 371 B, main.js 93.4 KB, styles.css 10.2 KB) playable immediately at 60fps",
            "46 / 46 independent deterministic tests passing (1,513 assertions) across ballistics, bridge demolition rerouting, grid outages, 3 multi-phase bosses, replay determinism, and OB1 codecs",
            "Visible-Chrome inspection (22 reviewed screenshots) caught 4 UX/visual polish issues and repaired, re-verified, and packaged the build inside the same run",
          ],
      evidence: zh ? "/zh-cn/cases/obsidian-bastion/" : "/cases/obsidian-bastion/",
      evidenceLabel: zh ? "查看一次运行全链路指标与 46 项单测档案" : "Inspect single-run telemetry & 46-test archive",
      actions: [
        {
          label: zh ? "立即在线试玩《黑曜防线》（104 KB）" : "Play Obsidian Bastion Live (104 KB)",
          href: "/games/obsidian-bastion/",
          primary: true,
          external: true,
        },
        {
          label: zh ? "阅读一次运行全闭环实录" : "Read the One-Run Story",
          href: zh ? "/zh-cn/blog/obsidian-bastion/" : "/blog/obsidian-bastion/",
        },
        {
          label: zh ? "查看完整技术档案" : "Full Case Archive",
          href: zh ? "/zh-cn/cases/obsidian-bastion/" : "/cases/obsidian-bastion/",
        },
      ],
      showcase: [
        {
          id: "combat",
          label: zh ? "实机战斗 · 炸桥改道与抛物线弹道" : "Live Combat · Bridge Demolition & Ballistic Arc",
          src: "/media/showcase/case-obsidian-bastion-combat.png",
          href: "/games/obsidian-bastion/",
          hrefLabel: zh ? "立即在线试玩" : "Play live now",
          alt: zh
            ? "《黑曜防线：弹道堡垒》v2 断桥河湾实机画面：上方熔岩桥炸毁后顶部提示 Span collapsed. Ground routes updated.，敌军实时绕行下方桥梁，高地迫击炮发射重力抛物线炮弹横跨峡谷"
            : "Obsidian Bastion v2 live combat on Shattered Crossing: upper lava span demolished with 'Span collapsed. Ground routes updated.' notice, enemies rerouting across the lower bridge under an arcing mortar shell",
          caption: zh
            ? "断桥河湾实机战斗（单次运行直出成品）：炸毁上方熔岩桥后流场即时重算绕行下方通道，高地迫击炮发射重力抛物线炮弹拦截纵队，底部 9 格热键栏覆盖 6 种炮塔、中继塔、地热反应堆与地震炸药。"
            : "Live combat on Shattered Crossing (shipped from one uninterrupted run): collapsing the upper bridge immediately reroutes the advancing column south while an elevated mortar lobs a gravity-arc shell across the chasm.",
        },
        {
          id: "title",
          label: zh ? "双语实时战场标题屏（熔炉测绘）" : "Live-Canvas Bilingual Title (Furnace Survey)",
          src: zh ? "/media/showcase/case-obsidian-bastion-title-zh.png" : "/media/showcase/case-obsidian-bastion-title-en.png",
          href: "/games/obsidian-bastion/",
          hrefLabel: zh ? "进入游戏标题屏" : "Open playable title",
          alt: zh
            ? "《黑曜防线：弹道堡垒》熔炉测绘风格标题主界面，背景为实时运行的自主防御战斗模拟，支持一键中英切换与独立音效/音乐开关"
            : "Obsidian Bastion Furnace Survey title screen backed by a live autonomous tactical battle simulation with instant EN/ZH toggle and independent SFX/BGM controls",
          caption: zh
            ? "熔炉测绘（Furnace Survey）视觉风格标题屏：背景运行真实 60 Hz 自主模拟引擎，右上角提供独立音效/配乐开关与无需重置战局的一键中英切换。"
            : "Furnace Survey art direction backed by the real 60 Hz autonomous battle engine, featuring independent SFX/BGM toggles and instant zero-reset EN/ZH localization.",
        },
        {
          id: "citadel",
          label: zh ? "第 6 关 · 无畏利维坦与电网超载" : "Level 6 · Dreadnought Leviathan & Surge",
          src: "/media/showcase/case-obsidian-bastion-citadel.png",
          href: "/games/obsidian-bastion/",
          hrefLabel: zh ? "挑战黑曜圣殿" : "Play Obsidian Citadel",
          alt: zh
            ? "第 6 关黑曜圣殿实机画面：无畏利维坦进入 Phase 3（380/1850 HP），电网超载 Surge 8s 与 99/100 MW 放射状金色供电链路，右侧检视 Arc Spire III 高地射程加成"
            : "Level 6 Obsidian Citadel live battle showing Dreadnought Leviathan in Phase 3 (380/1850 HP), Surge 8s active across a 99/100 MW radial power grid, and Arc Spire III high-ground inspector",
          caption: zh
            ? "终局战区《黑曜圣殿》：99/100 MW 放射状电网在 Surge 超载 1.45× 射速下迎战 Phase 3 无畏利维坦，右侧实时显示高地 +20% 射程与目标优先级控制。"
            : "Endgame Obsidian Citadel: a 99/100 MW radial power grid surging at 1.45× fire rate against Phase 3 Dreadnought Leviathan, with live high-ground +20% telemetry and targeting controls.",
        },
        {
          id: "editor",
          label: zh ? "实时地图编辑器与 OB1 分享码" : "Live Map Editor & OB1 Share Codes",
          src: "/media/showcase/case-obsidian-bastion-editor.png",
          href: "/games/obsidian-bastion/",
          hrefLabel: zh ? "打开地图编辑器" : "Try Map Editor",
          alt: zh
            ? "《黑曜防线》实时地图编辑器：支持全部 7 类地形与陆空出生点绘制、实时显示 Map valid Ready to test 连通性校验、一键 Test Play 与 OB1 分享码导入导出"
            : "Obsidian Bastion live Map Editor with 7 terrain brushes, ground/air entry markers, real-time 'Map valid · Ready to test' verification, Test Play, and OB1 level-code import/export",
          caption: zh
            ? "内置实时地图编辑器：绘制地形与陆空入口时即时校验路径连通性（Map valid · Ready to test），支持一键试玩与紧凑 UTF-8 `OB1` 关卡码导入导出。"
            : "Built-in Map Editor with live reachability validation ('Map valid · Ready to test'), instant Test Play, and canonical UTF-8 `OB1` share-code import/export.",
        },
        {
          id: "campaign",
          label: zh ? "6 大手写战区与 3 种地貌" : "6 Authored Campaigns & 3 Biomes",
          src: "/media/showcase/case-obsidian-bastion-campaign.png",
          href: "/games/obsidian-bastion/",
          hrefLabel: zh ? "查看六大战区" : "Browse all 6 maps",
          alt: zh
            ? "《黑曜防线》六大战区选择界面：余烬玄武岩、熔岩裂谷与霜火裂隙三大地貌下的灰烬峡口、断桥河湾、高压梯田、焦岩迷宫、霜火裂隙与黑曜圣殿"
            : "Six-mission campaign selector across Ember Basalt, Lava Rift, and Frostfire Rift biomes from Cinder Pass through Obsidian Citadel",
          caption: zh
            ? "灰烬峡口、断桥河湾、高压梯田、焦岩迷宫、霜火裂隙与黑曜圣殿六大双语战区，每关围绕独特的拆桥改道、开凿走廊或冗余电网战术设计。"
            : "Six authored bilingual boards across Ember Basalt, Lava Rift, and Frostfire Rift biomes, each built around distinct bridge-demolition, rock-excavation, or redundant-grid tactics.",
        },
        {
          id: "workbench",
          label: zh ? "OpenCorvus 工作台启动实拍（EN UI）" : "OpenCorvus Workbench Kickoff",
          src: "/media/showcase/case-obsidian-bastion-workbench-en.png",
          alt: zh
            ? "OpenCorvus 暗色工作台展示 GPT-6.2 Sol 读取 GAME_BRIEF.md 并启动 builtin/advanced 单次运行交付闭环的真实编排记录"
            : "OpenCorvus Obsidian dark workbench showing GPT-6.2 Sol ingesting GAME_BRIEF.md and kicking off the single-run builtin/advanced delivery workflow",
          caption: zh
            ? "OpenCorvus 暗色工作台实拍（英文界面）：一份 GAME_BRIEF.md 下发后即由内置 Advanced 专家团自主统筹规格、架构、实现、46 项单测与 Chrome 视觉修复全闭环。"
            : "Inside the OpenCorvus Obsidian dark workbench: one GAME_BRIEF.md launches the built-in Advanced squad across requirements, architecture, implementation, 46 tests, and visible-Chrome repair.",
        },
      ],
      image: null,
    },
    {
      id: "self-paper",
      badge: zh ? "零幻觉深度报告 · 9,061 条源码溯源网页 + 19 页双栏 PDF" : "Zero-Hallucination Report · 9,061 Source-Pinned Claims + 19p PDF",
      title: zh
        ? "可逐句点击查出处的交互式技术白皮书与出版级 LaTeX PDF"
        : "Source-Traceable Interactive Technical Paper & 19-Page LaTeX PDF",
      model: "GPT-6.2 Sol",
      qualityCatch: {
        trap: zh
          ? "大模型写长篇技术文档越往后越爱凑近似数字、编参考引用，读者一旦对照真实代码或原始表格就会发现漏洞百出。"
          : "Long-form LLM reports routinely drift into rounded numbers and stale references that collapse the moment a reader checks the underlying codebase.",
        intercept: zh
          ? "独立事实核查员与 8 角色同行审稿团并行挑刺，拦截行号锚点漂移与统计边界缺失等 13 项问题（8 MAJOR / 5 MINOR），逐条闭环修订后才允许封版。"
          : "An adversarial fact-checker and 8-role review squad caught 13 anchor and statistical-scope findings (8 MAJOR / 5 MINOR), enforcing full revision before sealing.",
        verified: zh
          ? "6.39 MB 交互式论文网页（点击任意 C01..CN 芯片直达文件路径与行号）+ 零未定义引用的 19 页 TeX Live 出版级 PDF。"
          : "6.39 MB interactive web reader (click any inline C01..CN chip to inspect exact file:line coordinates) + 19-page TeX Live PDF with 0 undefined citations.",
      },
      inputLabel: zh
        ? "一份 PAPER_BRIEF 规格驱动双专家团全闭环（Research Studio ↔ 8 角色 Academic Paper Review）"
        : "One PAPER_BRIEF driving a full dual-squad closed loop (Research Studio ↔ 8-role Academic Paper Review)",
      query: zh
        ? "给出一份严禁幻觉的 PAPER_BRIEF.md，让 OpenCorvus 以全链路自动化一次解决「数据核算、论文写作、矢量绘图、交互式网页构建、同行审稿与定稿修订」所有环节：\n\n1. 一手源码与实证建模（Research Studio）：锚定主仓 ae772b1d5af8（11 包 / 740,310 行源码 / 310,055 行测试 / 21 份架构规范）、冻结 AutomationBench 与 28,800 组离线压缩研究，自动生成 9,061 条可溯源主张账本、5 张矢量图、TeX Live 2025 双栏 PDF 与零依赖 Distill 风格交互式网页论文；\n2. 独立同行审稿（8 角色 Academic Paper Review）：并行完成文献、新颖性、逻辑、方法/统计、引文/幻觉与呈现六维审计，输出 review-register.md（0 CRITICAL / 8 MAJOR / 5 MINOR）；\n3. 单次修订闭环定稿（Camera-Ready v2）：在单次 52 分 55 秒运行中一次性解决全部 13/13 审稿意见、撰写作者回复信并重编 6.39 MB 交互式网页论文与 19 页出版级 PDF 绿色封版。"
        : "Give OpenCorvus one zero-hallucination PAPER_BRIEF.md to solve the entire research-to-publication loop—census, statistical verification, vector figures, interactive web reader, peer review, and final revision:\n\n1. Primary-source authoring (Research Studio): grounded in pinned HEAD ae772b1d5af8 (11 packages, 740,310 source LOC, 310,055 test LOC, 21 specs), frozen AutomationBench, and the 28,800-outcome compaction study—emitting a 9,061-claim ledger, 5 vector figures, a compiled TeX Live 2025 PDF, and a standalone Distill-style interactive web paper;\n2. Independent peer review (8-role Academic Paper Review): parallel audits across literature, novelty, logic, methods/facts, citation/hallucination, and presentation into review-register.md (0 CRITICAL / 8 MAJOR / 5 MINOR);\n3. One-pass Camera-Ready v2 seal: a single 52m 55s run resolves all 13/13 findings, writes the point-by-point author response, and ships the synchronized 6.39 MB interactive HTML edition and 19-page editorial PDF.",
      outputs: zh
        ? [
            "6.39 MB 零外部依赖 Distill 风格交互式论文网页：正文任意 C01..CN 主张芯片一键跳转，内置 9,061 条主张的即时搜索与四层证据筛选器",
            "同步编译 19 页出版级 TeX Live 2025 双栏 PDF（Libertinus + Inconsolata、13,703 词、0 未定义引用）与 5 张高清自研矢量图表",
            "8 角色独立同行审稿产出 11 份审计文件（0 CRITICAL / 8 MAJOR / 5 MINOR），Stage 3 单次 52 分 55 秒运行一次性修复全部 13/13 意见并绿色封版（42 项交付物）",
            "端到端覆盖 Fact-Checker 拦截返工、断网续跑与交互式阅读交付（3 阶段累计 4 小时 34 分、21 个会话，每条任务编号与边界如实可查）",
          ]
        : [
            "6.39 MB zero-dependency Distill-style interactive web paper: click any inline C01..CN chip to jump straight into a searchable, tier-filterable ledger of 9,061 traceable claims",
            "Synchronized 19-page editorial TeX Live 2025 two-column PDF (Libertinus + Inconsolata, 13,703 words, 0 undefined citations) and 5 bespoke vector figures",
            "8-role independent peer review emitted 11 audit artifacts (0 CRITICAL / 8 MAJOR / 5 MINOR), all 13/13 resolved in a single 52m 55s Stage 3 run sealing green with 42 deliverables",
            "Full long-horizon transparency across fact-check repair, mid-flight recovery, and interactive web publication (4h 34m across 3 stage tasks and 21 sessions)",
          ],
      evidence: zh ? "/zh-cn/cases/self-authored-paper/" : "/cases/self-authored-paper/",
      evidenceLabel: zh ? "查看完整交互式论文与审稿证据档案" : "Inspect full interactive paper & review archive",
      actions: [
        {
          label: zh ? "立即在线交互阅读论文（HTML）" : "Read Interactive Paper Live (HTML)",
          href: "/papers/self-authored-paper/",
          primary: true,
          external: true,
        },
        {
          label: zh ? "检索 9,061 条主张账本" : "Explore 9,061-Claim Ledger",
          href: "/papers/self-authored-paper/#ledger",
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
      ],
      showcase: [
        {
          id: "html",
          label: zh ? "交互式论文阅读首页（6.39 MB 网页）" : "Interactive Web Paper Hero (6.39 MB)",
          src: "/media/showcase/case-self-paper-html-hero-v2.png",
          href: "/papers/self-authored-paper/",
          hrefLabel: zh ? "在线打开交互式论文" : "Open interactive web paper",
          alt: zh
            ? "OpenCorvus 交付的 6.39 MB 零外部依赖 Distill 风格独立交互式 HTML 论文首页：浅色出版刊头、4 张分层证据卡片、固定章节目录与带可点击 C01..CN 主张芯片的摘要卡片"
            : "Hero view of the 6.39 MB zero-dependency Distill-style interactive web paper with editorial masthead, 4 evidence-tier KPI cards, sticky section rail, and clickable C01..CN claim chips",
          caption: zh
            ? "零外部依赖的 6.39 MB Distill 风格交互式论文阅读页：打开即可浏览四维核心证据卡、左侧固定章节导航，点击正文中任意 C01..CN 芯片即可直达原始证据坐标。"
            : "Zero-dependency 6.39 MB Distill-style interactive web paper: four evidence-tier KPI cards, sticky section navigation, and clickable inline C01..CN chips wired directly to primary-source coordinates.",
        },
        {
          id: "ledger",
          label: zh ? "交互式 Claim Ledger（9,061 条溯源）" : "Interactive Claim Ledger (9,061 Claims)",
          src: "/media/showcase/case-self-paper-ledger-v2.png",
          href: "/papers/self-authored-paper/#ledger",
          hrefLabel: zh ? "在线体验主张溯源检索" : "Search the live Claim Ledger",
          alt: zh
            ? "交互式 HTML 论文内置的 Claim Ledger 溯源检索界面：支持按关键词与 A/B/C/D 证据层级筛选 9,061 条主张，展开 C01 与 C02 精确展示源码路径、行号锚点、核验方法与边界说明"
            : "Embedded Interactive Claim Ledger inside the web paper showing live search and A/B/C/D tier filtering across 9,061 claims, with C01 and C02 expanded to exact file paths, line anchors, check steps, and boundaries",
          caption: zh
            ? "内嵌 9,061 条主张的交互式 Claim Ledger：无需后端或联网即可按关键词、主张 ID 与 A/B/C/D 证据层级实时检索，逐条展开源码行号、核验口径与诚实边界。"
            : "Embedded 9,061-claim Interactive Claim Ledger: offline instant search and A/B/C/D tier filtering revealing exact source paths, line anchors, verification steps, and scope boundaries for every claim.",
        },
        {
          id: "fig4",
          label: zh ? "交互论文矢量实证图（Fig 4）" : "Interactive Vector Figure 4 (SVG)",
          src: "/media/showcase/case-self-paper-fig4-v2.png",
          href: "/papers/self-authored-paper/#fig4_compaction_empirical",
          hrefLabel: zh ? "在交互论文中查看 Figure 4" : "Inspect Figure 4 in web paper",
          alt: zh
            ? "重绘后的 v2 Figure 4 出版级双面板矢量图：上方为 4 策略综合得分折线图，下方为 6 策略 150 轮三类失效热力矩阵，附无障碍长描述与表格一键跳转"
            : "Rebuilt v2 Figure 4 two-panel editorial SVG inside the interactive web paper showing 4-policy composite trajectories above and 150-turn failure heatmap below, paired with accessible description and direct table links",
          caption: zh
            ? "交互式网页内嵌矢量 Figure 4：结论式标题、翠绿零失效矩阵与警示红基线一目了然，底部提供完整无障碍长描述并可一键跳转 Table 4a / Table 4b 原表。"
            : "Embedded vector Figure 4 inside the interactive reader: conclusion-led headline, emerald zero-error vs. crimson baseline matrix, accessible long description, and direct cross-links to Table 4a / Table 4b.",
        },
        {
          id: "pdf",
          label: zh ? "19 页出版级 LaTeX PDF（封面与实证）" : "19-page editorial LaTeX PDF (Cover & Fig 4)",
          src: "/media/showcase/case-self-paper-pdf-spread-v2.png",
          href: "/papers/self-authored-paper/opencorvus-systems-paper.pdf",
          hrefLabel: zh ? "打开完整 19 页 PDF" : "Open full 19-page PDF",
          alt: zh
            ? "OpenCorvus 使用 TeX Live 2025（Libertinus + Inconsolata）编译的 19 页双栏出版级 PDF 跨页展示：左页为双色刊头、摘要卡片与 4 指标概览条，右页为嵌入重绘矢量 Figure 4 与着色 Table 4a"
            : "Two-page spread of the 19-page two-column LaTeX PDF compiled with TeX Live 2025 (Libertinus + Inconsolata): Page 1 title masthead and abstract card alongside Page 14 embedded vector Figure 4 and Table 4a",
          caption: zh
            ? "同步编译的 TeX Live 2025 出版级双栏 PDF（19 页、Libertinus + Inconsolata、零未定义引用）：与交互式网页共享同一套数据模型与矢量图表。"
            : "Synchronized TeX Live 2025 editorial PDF (19 pages, Libertinus + Inconsolata, 0 undefined citations) generated from the same manuscript model and vector figures as the interactive web edition.",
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
            ? "PDF 内嵌矢量图表跨页实拍：第 5 页并排展示双平面系统架构图（Figure 1）与主仓子系统量化图（Figure 2），第 17 页呈现隔离样本口径的 AutomationBench 与实跑案例总览（Figure 5）。"
            : "Embedded vector figures inside the compiled PDF: Page 5 pairs the two-plane System Architecture (Figure 1) and Monorepo Census (Figure 2), while Page 17 presents the isolated AutomationBench and Live Showcase summary (Figure 5).",
        },
        {
          id: "workbench",
          label: zh ? "v2 单次定稿工作台（52m 55s · 42 交付物）" : "v2 Single-Pass Workbench (52m 55s · 42 Files)",
          src: zh ? "/media/showcase/case-self-paper-mission-dark-zh.png" : "/media/showcase/case-self-paper-mission-dark-en.png",
          alt: zh
            ? "OpenCorvus 极简暗色工作台展示 GPT-6.2 Sol 驱动的 Camera-Ready v2 修订任务绿色已完成状态（52 分 55 秒、54 条文件修改记录与右侧 42 项交付物清单）"
            : "OpenCorvus minimalist Obsidian dark workbench showing the completed GPT-6.2 Sol Camera-Ready v2 Revision Mission (52m 55s, 54 file change records, and Right Dock Deliverables (42))",
          caption: zh
            ? "Camera-Ready v2 单次运行 52 分 55 秒绿色封版：一次性解决全部 13/13 审稿意见，中央记录 54 条文件修改，右侧交付栏完整列出 42 项 HTML/PDF/矢量图/主张账本文件。"
            : "Camera-Ready v2 sealed green in one 52m 55s pass: resolved all 13/13 review findings with 54 file change records and all 42 downloadable HTML/PDF/vector/ledger deliverables in the Right Dock.",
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
            ? "阶段 2 独立同行审稿（builtin/academic-paper-review）：8 位审稿专家从文献、新颖性、逻辑、统计、引文与呈现六维独立审计，汇总交付 11 份审计文件（0 CRITICAL / 8 MAJOR / 5 MINOR）。"
            : "Stage 2 Independent Peer Review (builtin/academic-paper-review, captured in Chinese UI): 8 specialist roles audited literature, novelty, logic, methods/facts, citations, and presentation into 11 audit artifacts (0 CRITICAL, 8 MAJOR, 5 MINOR).",
        },
      ],
      image: null,
    },
  ]
}

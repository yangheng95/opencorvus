import type { PublicLocale } from "./public-market"

export type GalleryCaseID = "self-paper" | "obsidian-bastion"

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
  /** Compact secondary image rendered inside the metadata rail. */
  readonly image: string | null
  readonly imageAlt?: string
}

/** High-signal flagship case facts. Model provenance and honest limits stay visible. */
export function galleryCases(locale: PublicLocale): readonly GalleryCaseEntry[] {
  const zh = locale === "zh-cn"
  return [
    {
      id: "self-paper",
      badge: zh ? "旗舰双专家团 · 自述论文 + 独立审稿 + v2 定稿" : "Flagship Dual-Squad · Self-Paper + Peer Review + v2",
      title: zh
        ? "OpenCorvus 自述学术系统论文（撰写→审稿→定稿）"
        : "OpenCorvus writes, peer-reviews & revises its own systems paper",
      model: "GPT-6.2 Sol",
      inputLabel: zh
        ? "三阶段双专家团长程任务（Research Studio ↔ Academic Paper Review）"
        : "Three-stage dual-squad pipeline (Research Studio ↔ Academic Paper Review)",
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
          hrefLabel: zh ? "在论文中查看 Figure 4" : "Inspect Figure 4 in HTML",
          alt: zh
            ? "重绘后的 v2 Figure 4 出版级双面板图表：上方为 4 策略综合得分误差条森林图，下方为 8 策略在 2K/4K/8K 预算下的三类失效均值误差条"
            : "Rebuilt v2 Figure 4 two-panel editorial chart showing 4-policy composite scores with marginal 95% CIs above and 8-policy failure events per trajectory across 2K/4K/8K budgets below",
          caption: zh
            ? "重绘后的出版级矢量 Figure 4：直接给出结论型标题、显式 NR 未报告标记、0–1 / 0–6 刻度锚点与完整来源溯源。"
            : "Rebuilt publication-grade vector Figure 4 featuring a conclusion-led headline, explicit NR markers for unreported comparator CIs, 0–1 / 0–6 scale anchors, and direct CSV provenance.",
        },
      ],
      image: null,
    },
    {
      id: "obsidian-bastion",
      badge: zh ? "旗舰游戏工程 · 在线即玩 + 引擎压测进化" : "Flagship Game Engineering · Live Playable + Harness Stress-Test",
      title: zh
        ? "《黑曜防线：弹道堡垒》可破坏地形电网塔防游戏"
        : "Obsidian Bastion: destructible-terrain power-grid tactical game",
      model: "GPT-6.2 Sol",
      inputLabel: zh
        ? "Advanced 多专家工程 Mission（架构→引擎→6 战役→3 Boss→地图编辑器→39 项确定性单测）"
        : "Advanced multi-expert engineering Mission (architecture → engine → 6 campaigns → 3 bosses → map editor → 39 deterministic tests)",
      query: zh
        ? "在零外部依赖、纯 TypeScript + Canvas2D + Web Audio 合成条件下，从零打造可在线畅玩的战略弹道塔防游戏《黑曜防线：弹道堡垒（OBSIDIAN BASTION）》：\n\n1. 物理弹道与可破坏地形：重力抛物线迫击炮、高地 +20% 射程、裂岩三阶段爆破改道、地震炸药与重炮炸毁桥梁重算流场路径、弹坑减速 25%；\n2. 多跳电网拓扑：60 MW 基础电容、中继塔跨峡谷供能、地热反应堆 +40 MW、敌方破坏者/铁巨像断电威胁、电网超载 +45% 射速；\n3. 6 大手写战役 + 无尽模式 + 3 名多阶段 Boss（钻地领主、铁巨像、利维坦）+ 含 UTF-8 分享码编解码的实时地图编辑器 + 中英双语 UI 与 39 项确定性仿真单测。"
        : "Build OBSIDIAN BASTION from scratch with zero external runtime dependencies (pure TypeScript + Canvas2D + procedural Web Audio synthesis):\n\n1. True ballistics & destructible terrain: gravity-arc mortars with moving-target lead, +20% high-ground range, 3-stage rock fracturing, bridge demolition via seismic charges & overlapping shells triggering live flow-field rerouting, and 25% crater slow;\n2. Multi-hop power-grid topology: 60 MW base grid, chasm-spanning relays, +40 MW geothermal reactors, Saboteur/Colossus outage threats, and +45% Overdrive cadence;\n3. 6 authored campaigns + Endless Siege + 3 multi-phase bosses (Siege Driller, Iron Colossus, Leviathan) + real-time Map Editor with compact UTF-8 share-code codec + full EN/ZH UI and 39 deterministic simulation tests.",
      outputs: zh
        ? [
            "零依赖纯静态构建仅 116 KB（index.html / main.js / main.css / bastion.svg），点击即可在浏览器 60fps 畅玩",
            "39 / 39 确定性仿真单测全绿（2,053 次断言）：覆盖重力弹道、穿透、冰冻脆化、电网断路、拆桥改道、3 Boss 多阶段 AI 与回放一致性",
            "6 大手写战役关卡（3 种地貌）+ 无尽模式 + 中英双语实时切换 + 带有效路线校验与 UTF-8 分享码的地图编辑器",
            "真实长程压测直接揪出并推动修复了 6 批 OpenCorvus Harness 核心缺陷（异步 Worker 隔离、KV 缓存保活、半截流续跑、并发 Worktree 护栏、Hooks 与 OS 沙箱）",
          ]
        : [
            "Zero-dependency static bundle in just 116 KB (index.html / main.js / main.css / bastion.svg), playable immediately in-browser at 60fps",
            "39 / 39 deterministic simulation tests passing (2,053 assertions): gravity arcs, railgun piercing, cryo-brittle combos, grid outages, bridge demolition rerouting, 3 multi-phase bosses, and replay determinism",
            "6 authored campaign levels across 3 biomes + Endless Siege + instant EN/ZH switching + live Map Editor with route validation and UTF-8 share-code codec",
            "Stress-testing this mission in production directly exposed and drove 6 commits of OpenCorvus Harness upgrades (worker abort isolation, KV cache stability, mid-stream resume, worktree guards, Hooks, and OS sandbox)",
          ],
      evidence: zh ? "/zh-cn/cases/obsidian-bastion/" : "/cases/obsidian-bastion/",
      evidenceLabel: zh ? "查看游戏技术拆解与实测证据" : "Inspect game architecture & test evidence",
      actions: [
        {
          label: zh ? "立即在线试玩《黑曜防线》" : "Play Obsidian Bastion Live",
          href: "/games/obsidian-bastion/",
          primary: true,
          external: true,
        },
        {
          label: zh ? "阅读游戏与框架进化故事" : "Read the Engineering Story",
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
          label: zh ? "实机战术战斗 · 电网拓扑与弹道抛物线" : "Live Tactical Combat · Power Grid & Ballistics",
          src: "/media/showcase/case-obsidian-bastion-combat.png",
          href: "/games/obsidian-bastion/",
          hrefLabel: zh ? "打开可玩游戏" : "Launch playable game",
          alt: zh
            ? "《黑曜防线：弹道堡垒》断桥河湾实机战斗画面：金色多跳电网连线、迫击炮抛物线弹道、熔岩峡谷双桥、右侧电弧塔战术检查与底部 9 格建造栏"
            : "Obsidian Bastion live combat on Shattered Crossing showing golden multi-hop power grid links, parabolic mortar arc, twin lava-chasm bridges, right-side Arc Tower inspector, and 9-slot build dock",
          caption: zh
            ? "断桥河湾实机战斗（1440×900 零滚动适配）：金色连线实时呈现 41/60 MW 电网拓扑，高地迫击炮发射重力抛物线炮弹，底部 9 格热键栏覆盖 6 种炮塔、中继塔、地热反应堆与地震炸药。"
            : "Live combat on Shattered Crossing (1440×900 zero-scroll fit): golden power links visualize the 41/60 MW topology, an elevated mortar lobs a gravity-arc shell, and the 9-slot dock spans 6 turrets, relays, geothermal reactors, and seismic charges.",
        },
        {
          id: "title",
          label: zh ? "双语实时背景标题屏" : "Live-Canvas Bilingual Title Screen",
          src: zh ? "/media/showcase/case-obsidian-bastion-title-zh.png" : "/media/showcase/case-obsidian-bastion-title-en.png",
          href: "/games/obsidian-bastion/",
          hrefLabel: zh ? "开始游玩" : "Play now",
          alt: zh
            ? "《黑曜防线：弹道堡垒》标题主界面，背景为实时运行的自主防御模拟战场，提供开始战役、无尽围攻与地图编辑器入口及中英切换"
            : "Obsidian Bastion title screen over a live autonomous defense simulation canvas with Campaign, Endless Siege, Map Editor, audio toggles, and instant language switch",
          caption: zh
            ? "标题屏背景即为真实运行的自主防御模拟引擎，支持音效/程序化音乐开关与一键中英双语切换。"
            : "Title screen backed by the live autonomous defense simulation with procedural Web Audio SFX/music toggles and instant EN/ZH localization.",
        },
        {
          id: "citadel",
          label: zh ? "第 6 关 · 黑曜要塞四向围攻与 Boss 战" : "Level 6 · Obsidian Citadel 4-Vector Siege",
          src: "/media/showcase/case-obsidian-bastion-citadel.png",
          href: "/games/obsidian-bastion/",
          hrefLabel: zh ? "挑战黑曜要塞" : "Play Obsidian Citadel",
          alt: zh
            ? "第 6 关黑曜要塞终局战场：地热核心枢纽、四向进攻路径、冰霜-电弧连携防线与波次预告面板"
            : "Level 6 Obsidian Citadel endgame arena featuring a central geothermal nexus, four-vector enemy approach lanes, and wave telemetry",
          caption: zh
            ? "终局战役《黑曜要塞》：开局围绕地热枢纽布防，迎战包含利维坦在内的四向协同围攻。"
            : "Endgame campaign Obsidian Citadel: defend a four-vector geothermal fortress against escalating siege waves culminating in the Leviathan boss.",
        },
        {
          id: "campaign",
          label: zh ? "6 大手写战役与 3 种地貌选择" : "6 Authored Campaigns & 3 Biomes",
          src: "/media/showcase/case-obsidian-bastion-campaign.png",
          href: "/games/obsidian-bastion/",
          hrefLabel: zh ? "查看全部 6 关" : "Explore all 6 levels",
          alt: zh
            ? "战役总览界面展示余烬玄武岩、熔岩裂谷与冰火断层三大地貌下的 6 个手写关卡卡片与星级评分"
            : "Campaign briefing screen displaying all 6 authored levels across Cinder Basalt, Lava Rift, and Frostfire Fault biomes with star ratings",
          caption: zh
            ? "余烬玄武岩、熔岩裂谷、冰火断层三大地貌共 6 个手写关卡，每关均有独特地形爆破与电网战术解法。"
            : "Six hand-crafted missions across Cinder Basalt, Lava Rift, and Frostfire Fault biomes, each designed around distinct terrain-demolition and power-grid puzzles.",
        },
        {
          id: "workbench",
          label: zh ? "OpenCorvus 暗色工作台实跑记录" : "OpenCorvus Workbench Mission Trace",
          src: zh ? "/media/showcase/case-obsidian-bastion-workbench-zh.png" : "/media/showcase/case-obsidian-bastion-workbench-en.png",
          alt: zh
            ? "OpenCorvus 暗色工作台展示 GPT-6.2 Sol 驱动的黑曜防线游戏工程任务谱系、多专家并行编排记录与代码变更审阅视图"
            : "OpenCorvus Obsidian dark workbench displaying the GPT-6.2 Sol Obsidian Bastion Mission lineage, multi-expert orchestration trace, and reviewable code changes",
          caption: zh
            ? "真实运行于 OpenCorvus + GPT-6.2 Sol（builtin/advanced）：这段高压长程实跑不仅产出了完整游戏，更直接驱动了框架 6 轮底层稳定性与缓存升级。"
            : "Executed live on OpenCorvus + GPT-6.2 Sol (builtin/advanced): this high-pressure long-horizon run produced both the playable game and 6 commits of core harness hardening.",
        },
      ],
      image: null,
    },
  ]
}
